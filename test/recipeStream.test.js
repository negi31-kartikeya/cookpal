// End-to-end tests of POST /api/recipe through the real Worker entry point,
// with a fake network and fake KV.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { PROMPT_VERSION } from "../src/prompts/extract.js";
import { fakeKV, installFakeFetch, silenceLogs, youtubeItem, modelAnswer, jsonResponse } from "./helpers.js";

const ID = "Mtrg3To4VCg";
const LINK = `https://www.youtube.com/watch?v=${ID}`;
const TODAY = new Date().toISOString().slice(0, 10);

const extracted = {
  is_recipe: true,
  dish: "Dal tadka",
  language: "Hindi",
  has_narration: true,
  servings: { value: 4, source: "audio" },
  ingredients: [{ name: "toor dal", local_name: "arhar dal", quantity: 1, unit: "cup", source: "audio", first_seen: "00:40" }],
  equipment: ["pressure cooker"],
  steps: [{ n: 1, instruction: "Pressure cook the dal.", start: "00:40", end: "01:10", uses: [{ ingredient: "toor dal", quantity: 1, unit: "cup" }], doneness_cue: "3 whistles", parallel_with: [], source: "audio" }],
  tips: [],
  video_notes: [{ at: "02:00", note: "Use ghee for the tadka for the dhaba taste." }],
  uncertain: [],
};

let realFetch;
let env;
beforeEach(() => {
  realFetch = globalThis.fetch;
  silenceLogs();
  env = {
    KV: fakeKV(),
    OPENROUTER_API_KEY: "test-openrouter-key",
    YOUTUBE_API_KEY: "test-youtube-key",
    CHEAP_MODEL: "test/cheap",
    EXTRACT_MODEL: "test/extract",
    MAX_VIDEO_MINUTES: "30",
    DAILY_SPEND_CAP_USD: "2",
    VISITOR_DAILY_LIMIT: "10",
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// The cheap model (pre-check) and the extraction model share the OpenRouter route;
// tell them apart by the model name in the request body.
function openrouterRoute({ precheck = { verdict: "recipe", dish: "Dal tadka" }, extraction = extracted, extractionCost = 0.05 } = {}) {
  return (u, init) => {
    const body = JSON.parse(init.body);
    if (body.model === "test/cheap") return modelAnswer(precheck, 0.0002);
    assert.deepEqual(body.provider, { order: ["google-ai-studio"], allow_fallbacks: false });
    assert.equal(body.messages[0].content[1].video_url.url, LINK);
    return typeof extraction === "function" ? extraction() : modelAnswer(extraction, extractionCost);
  };
}

async function postRecipe(url = LINK, headers = {}) {
  const ctx = { waitUntil: () => {} };
  const res = await worker.fetch(
    new Request("https://cookpal.test/api/recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", ...headers },
      body: JSON.stringify({ url }),
    }),
    env,
    ctx,
  );
  assert.match(res.headers.get("Content-Type"), /ndjson/);
  const text = await res.text();
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

const last = (events) => events[events.length - 1];

test("fresh extraction: streams status → video → recipe, caches it and records spend", async () => {
  installFakeFetch({ youtube: () => jsonResponse(youtubeItem()), openrouter: openrouterRoute() });
  const events = await postRecipe();

  assert.deepEqual(
    events.filter((e) => e.type !== "heartbeat").map((e) => e.type),
    ["status", "video", "status", "recipe"],
  );
  const done = last(events);
  assert.equal(done.cached, false);
  assert.equal(done.recipe.dish, "Dal tadka");
  assert.equal(done.recipe.steps[0].start_s, 40);
  assert.equal(done.video.id, ID);
  assert.equal(done.extraction.cost_usd, 0.05);

  assert.ok(env.KV.store.has(`recipe:${PROMPT_VERSION}:${ID}`), "recipe cached");
  assert.equal(Number(env.KV.store.get(`spend:${TODAY}`)), 0.0502, "pre-check + extraction cost recorded");
  assert.equal(JSON.stringify(events).includes("test-"), false, "no keys in the stream");
});

test("second request for the same video is served from cache with no network calls", async () => {
  installFakeFetch({ youtube: () => jsonResponse(youtubeItem()), openrouter: openrouterRoute() });
  await postRecipe();

  const calls = installFakeFetch({});
  const events = await postRecipe(`https://youtu.be/${ID}`);
  assert.equal(calls.length, 0);
  assert.equal(last(events).type, "recipe");
  assert.equal(last(events).cached, true);
});

test("GET /api/recipe/<id> returns the cached recipe, or not_cached", async () => {
  const get = () => worker.fetch(new Request(`https://cookpal.test/api/recipe/${ID}`), env, {});
  let res = await get();
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_cached");

  installFakeFetch({ youtube: () => jsonResponse(youtubeItem()), openrouter: openrouterRoute() });
  await postRecipe();
  res = await get();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).recipe.dish, "Dal tadka");
});

test("a video the extractor rejects is cached as a rejection, so nobody pays twice", async () => {
  installFakeFetch({
    youtube: () => jsonResponse(youtubeItem()),
    openrouter: openrouterRoute({ precheck: { verdict: "unsure" }, extraction: { is_recipe: false, rejection_reason: "A kitchen tour." } }),
  });
  let events = await postRecipe();
  assert.equal(last(events).error.code, "not_a_recipe");

  const calls = installFakeFetch({});
  events = await postRecipe();
  assert.equal(last(events).error.code, "not_a_recipe");
  assert.equal(calls.length, 0);
});

test("budget exhausted: no pre-check, no extraction, cached recipes still served", async () => {
  env.KV.store.set(`spend:${TODAY}`, "2.5");
  const calls = installFakeFetch({});
  const events = await postRecipe();
  assert.equal(last(events).error.code, "budget_exhausted");
  assert.equal(calls.length, 0);
});

test("the spend cap can be raised live via KV, without a deploy", async () => {
  env.KV.store.set(`spend:${TODAY}`, "2.5");
  env.KV.store.set("config:daily_spend_cap_usd", "5");
  installFakeFetch({ youtube: () => jsonResponse(youtubeItem()), openrouter: openrouterRoute() });
  assert.equal(last(await postRecipe()).type, "recipe");
});

test("visitor limit stops new extractions after the pre-check", async () => {
  env.VISITOR_DAILY_LIMIT = "1";
  installFakeFetch({ youtube: () => jsonResponse(youtubeItem()), openrouter: openrouterRoute() });
  assert.equal(last(await postRecipe()).type, "recipe");

  const otherId = "aaaaaaaaaaa";
  const events = await postRecipe(`https://www.youtube.com/watch?v=${otherId}`);
  assert.equal(last(events).error.code, "visitor_limit");

  // A different visitor is not affected.
  installFakeFetch({
    youtube: () => jsonResponse(youtubeItem()),
    openrouter: (u, init) => modelAnswer(JSON.parse(init.body).model === "test/cheap" ? { verdict: "recipe" } : extracted),
  });
  const other = await postRecipe(`https://www.youtube.com/watch?v=${otherId}`, { "CF-Connecting-IP": "198.51.100.1" });
  assert.equal(last(other).type, "recipe");
});

test("a failed extraction reports an error and still records what it cost", async () => {
  installFakeFetch({
    youtube: () => jsonResponse(youtubeItem()),
    openrouter: openrouterRoute({
      extraction: () => jsonResponse({ id: "gen-x", choices: [{ message: { content: "not json" }, finish_reason: "length" }], usage: { cost: 0.07 } }),
    }),
  });
  const events = await postRecipe();
  assert.equal(last(events).error.code, "upstream_error");
  assert.equal(Number(env.KV.store.get(`spend:${TODAY}`)), 0.0702);
  assert.equal(env.KV.store.has(`recipe:${PROMPT_VERSION}:${ID}`), false, "failures are not cached");
});

test("pre-check rejections come through the stream as error events", async () => {
  installFakeFetch({ youtube: () => jsonResponse(youtubeItem({ contentDetails: { duration: "PT45M" } })), openrouter: () => assert.fail() });
  assert.equal(last(await postRecipe()).error.code, "too_long");

  installFakeFetch({});
  assert.equal(last(await postRecipe("https://www.instagram.com/reel/C1a2b3c4d5e/")).error.action, "paste_caption");
});
