// Pre-check tests with a fake fetch: no real network calls, no real keys.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { precheck, publicPrecheck } from "../src/precheck.js";

const ID = "dQw4w9WgXcQ";
const LINK = `https://www.youtube.com/watch?v=${ID}`;
const env = {
  OPENROUTER_API_KEY: "test-openrouter-key",
  YOUTUBE_API_KEY: "test-youtube-key",
  CHEAP_MODEL: "test/cheap-model",
  MAX_VIDEO_MINUTES: "30",
};

let realFetch;
let calls;

beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = [];
  console.log = () => {}; // keep test output quiet
  console.error = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Routes fake responses by host. `youtube` / `openrouter` / `oembed` are functions returning a Response.
function fakeFetch({ youtube, openrouter, oembed }) {
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push(u.hostname + u.pathname);
    if (u.hostname === "www.googleapis.com") return youtube(u, init);
    if (u.hostname === "openrouter.ai") return openrouter(u, init);
    if (u.pathname === "/oembed") return oembed(u, init);
    throw new Error(`unexpected fetch ${url}`);
  };
}

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function videoItem(overrides = {}) {
  return {
    items: [
      {
        snippet: {
          title: "Paneer Butter Masala | Restaurant style",
          channelTitle: "Some Kitchen",
          description: "Ingredients: 200 g paneer, 2 tbsp butter...",
          liveBroadcastContent: "none",
          thumbnails: { high: { url: "https://i.ytimg.com/hq.jpg" } },
          ...overrides.snippet,
        },
        contentDetails: { duration: "PT9M30S", ...overrides.contentDetails },
        status: { privacyStatus: "public", embeddable: true, ...overrides.status },
      },
    ],
  };
}

const classifierSays = (answer) => () =>
  jsonResponse({ id: "gen-1", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { cost: 0.0002 } });

test("a normal recipe video passes with metadata and verdict", async () => {
  fakeFetch({
    youtube: () => jsonResponse(videoItem()),
    openrouter: classifierSays({ verdict: "recipe", reason: "Cooking tutorial", dish: "Paneer butter masala", description_has_recipe: true }),
  });
  const result = publicPrecheck(await precheck(env, LINK));
  assert.equal(result.video.id, ID);
  assert.equal(result.video.duration_seconds, 570);
  assert.equal(result.verdict, "recipe");
  assert.equal(result.likely_dish, "Paneer butter masala");
  assert.deepEqual(result.warnings, []);
  assert.equal("description" in result.video, false, "description stays on the server");
});

test("the API key is sent to the Data API but never appears in the public result", async () => {
  let seenUrl;
  fakeFetch({
    youtube: (u) => ((seenUrl = u), jsonResponse(videoItem())),
    openrouter: classifierSays({ verdict: "recipe" }),
  });
  const result = await precheck(env, LINK);
  assert.equal(seenUrl.searchParams.get("key"), "test-youtube-key");
  assert.equal(JSON.stringify(publicPrecheck(result)).includes("test-"), false);
});

test("videos over the cap are rejected before any AI call", async () => {
  fakeFetch({
    youtube: () => jsonResponse(videoItem({ contentDetails: { duration: "PT42M" } })),
    openrouter: () => assert.fail("should not call the model"),
  });
  await assert.rejects(precheck(env, LINK), { code: "too_long", details: { minutes: 42, max_minutes: 30 } });
});

test("private or deleted videos are rejected", async () => {
  fakeFetch({ youtube: () => jsonResponse({ items: [] }), openrouter: () => assert.fail() });
  await assert.rejects(precheck(env, LINK), { code: "video_unavailable" });
});

test("live streams are rejected", async () => {
  fakeFetch({
    youtube: () => jsonResponse(videoItem({ snippet: { liveBroadcastContent: "live" } })),
    openrouter: () => assert.fail(),
  });
  await assert.rejects(precheck(env, LINK), { code: "live_stream" });
});

test("a clear non-recipe is rejected with the model's reason", async () => {
  fakeFetch({
    youtube: () => jsonResponse(videoItem({ snippet: { title: "Top 10 gadgets of 2026" } })),
    openrouter: classifierSays({ verdict: "not_recipe", reason: "It is a gadget review." }),
  });
  await assert.rejects(precheck(env, LINK), { code: "not_a_recipe", message: /gadget review/ });
});

test("'unsure' is let through", async () => {
  fakeFetch({ youtube: () => jsonResponse(videoItem()), openrouter: classifierSays({ verdict: "unsure" }) });
  assert.equal((await precheck(env, LINK)).classification.verdict, "unsure");
});

test("if the cheap model fails, the video is let through (fail open) with a warning", async () => {
  fakeFetch({ youtube: () => jsonResponse(videoItem()), openrouter: () => jsonResponse({ error: { message: "boom" } }, 500) });
  const result = await precheck(env, LINK);
  assert.equal(result.classification.verdict, "unsure");
  assert.ok(result.warnings.includes("classifier_unavailable"));
});

test("non-embeddable and age-restricted videos pass with warnings", async () => {
  fakeFetch({
    youtube: () =>
      jsonResponse(videoItem({ status: { embeddable: false }, contentDetails: { contentRating: { ytRating: "ytAgeRestricted" } } })),
    openrouter: classifierSays({ verdict: "recipe" }),
  });
  const result = publicPrecheck(await precheck(env, LINK));
  assert.equal(result.video.embeddable, false);
  assert.deepEqual(result.warnings.sort(), ["age_restricted", "not_embeddable"]);
});

test("without a YouTube key it falls back to oEmbed (no duration)", async () => {
  fakeFetch({
    youtube: () => assert.fail("no key, so no Data API call"),
    oembed: () => jsonResponse({ title: "Dal tadka", author_name: "Home Chef", thumbnail_url: "https://i.ytimg.com/x.jpg" }),
    openrouter: classifierSays({ verdict: "recipe" }),
  });
  const result = await precheck({ ...env, YOUTUBE_API_KEY: undefined }, LINK);
  assert.equal(result.meta.source, "oembed");
  assert.ok(result.warnings.includes("duration_unknown"));
});

test("if the Data API fails (e.g. quota), it falls back to oEmbed", async () => {
  fakeFetch({
    youtube: () => jsonResponse({ error: { message: "quotaExceeded" } }, 403),
    oembed: () => jsonResponse({ title: "Dal tadka", author_name: "Home Chef" }),
    openrouter: classifierSays({ verdict: "recipe" }),
  });
  assert.equal((await precheck(env, LINK)).meta.source, "oembed");
});

test("Instagram links go to the paste-caption fallback without any network call", async () => {
  fakeFetch({ youtube: () => assert.fail(), openrouter: () => assert.fail(), oembed: () => assert.fail() });
  await assert.rejects(precheck(env, "https://www.instagram.com/reel/C1a2b3c4d5e/"), {
    code: "instagram_paste_caption",
    action: "paste_caption",
  });
  assert.equal(calls.length, 0);
});
