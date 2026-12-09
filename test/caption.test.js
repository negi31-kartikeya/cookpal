// POST /api/caption through the real Worker entry point, with fake network and KV.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { normalizeRecipe } from "../src/recipe.js";
import { fakeKV, installFakeFetch, silenceLogs, modelAnswer } from "./helpers.js";

const CAPTION = `Masala chai ☕ for 2
Ingredients: 1.5 cups water, 1 cup milk, 2 tsp chai patti, 1 inch adrak, sugar to taste
Boil water with crushed adrak, add chai patti, then milk. Simmer 3-4 minutes. #chai #reels`;

const chai = {
  is_recipe: true,
  caption_status: "full",
  dish: "Masala chai",
  language: "English",
  servings: { value: 2, source: "caption" },
  ingredients: [
    { name: "water", quantity: 1.5, unit: "cup", source: "caption", first_seen: "00:10" },
    { name: "ginger", local_name: "adrak", quantity: 1, unit: "inch", source: "on_screen" },
    { name: "sugar", quantity: null, unit: "to taste", source: "caption" },
  ],
  equipment: [],
  steps: [{ n: 1, instruction: "Simmer for 3-4 minutes.", start: "00:20", timer_seconds: 180, uses: [{ ingredient: "water", quantity: 1.5, unit: "cup" }], source: "audio" }],
  tips: [],
  video_notes: [{ at: "00:30", note: "should be dropped" }],
  uncertain: [],
};

let realFetch;
let env;
beforeEach(() => {
  realFetch = globalThis.fetch;
  silenceLogs();
  env = { KV: fakeKV(), OPENROUTER_API_KEY: "test-key", CHEAP_MODEL: "test/cheap", DAILY_SPEND_CAP_USD: "2", VISITOR_DAILY_LIMIT: "10" };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function postCaption(body) {
  const res = await worker.fetch(
    new Request("https://cookpal.test/api/caption", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify(body),
    }),
    env,
    {},
  );
  return { status: res.status, body: await res.json() };
}

test("a caption becomes a text-only recipe: no timestamps, no notes, everything 'from the caption'", async () => {
  const calls = installFakeFetch({ openrouter: () => modelAnswer(chai, 0.0004) });
  const { status, body } = await postCaption({ caption: CAPTION, url: "https://www.instagram.com/reel/C1a2b3c4d5e/?igsh=x" });

  assert.equal(status, 200);
  assert.match(body.video.id, /^cap-[0-9a-f]{12}$/);
  assert.equal(body.video.platform, "instagram_caption");
  assert.equal(body.video.source_url, "https://www.instagram.com/reel/C1a2b3c4d5e/");
  assert.equal(body.recipe.caption_status, "full");
  assert.ok(body.recipe.ingredients.every((i) => i.first_seen_s === null));
  assert.equal(body.recipe.ingredients.find((i) => i.name === "ginger").source, "caption", "no video was seen");
  assert.equal(body.recipe.steps[0].start_s, null);
  assert.equal(body.recipe.steps[0].source, "caption");
  assert.deepEqual(body.recipe.video_notes, []);

  assert.deepEqual(calls.map((c) => c.name), ["openrouter"], "only the model is called");
  assert.ok(calls.every((c) => !c.url.hostname.includes("instagram")), "Instagram is never fetched");
  assert.match(calls[0].body.messages[1].content, /<<<CAPTION\n[\s\S]*CAPTION>>>/, "caption is fenced as untrusted data");
});

test("the same caption again is served from cache, free", async () => {
  installFakeFetch({ openrouter: () => modelAnswer(chai) });
  const first = await postCaption({ caption: CAPTION });
  const calls = installFakeFetch({});
  const again = await postCaption({ caption: `  ${CAPTION.toUpperCase()}  ` }); // whitespace/case don't matter
  assert.equal(calls.length, 0);
  assert.equal(again.body.cached, true);
  assert.equal(again.body.video.id, first.body.video.id);

  const res = await worker.fetch(new Request(`https://cookpal.test/api/recipe/${first.body.video.id}`), env, {});
  assert.equal((await res.json()).recipe.dish, "Masala chai", "cached GET works for caption ids");
});

test("'comment RECIPE for DM' captions are rejected clearly, and the rejection is cached", async () => {
  installFakeFetch({
    openrouter: () =>
      modelAnswer({ is_recipe: false, caption_status: "no_recipe", rejection_reason: "The caption asks viewers to comment RECIPE to get it by DM." }),
  });
  const teaser = { caption: "Best paneer tikka ever 🔥 Comment RECIPE and I'll DM you! #paneer #foodie" };
  let { status, body } = await postCaption(teaser);
  assert.equal(status, 422);
  assert.equal(body.error.code, "caption_no_recipe");
  assert.match(body.error.message, /comment RECIPE/);
  assert.match(body.error.message, /won't guess/);

  const calls = installFakeFetch({});
  ({ body } = await postCaption(teaser));
  assert.equal(body.error.code, "caption_no_recipe");
  assert.equal(calls.length, 0);
});

test("ingredients-only captions keep the ingredients and no steps", async () => {
  installFakeFetch({
    openrouter: () =>
      modelAnswer({
        is_recipe: true,
        caption_status: "ingredients_only",
        dish: "Poha",
        servings: { value: null, source: "missing" },
        ingredients: [{ name: "poha", quantity: 2, unit: "cup", source: "caption" }],
        steps: [],
        uncertain: ["The caption doesn't include the method."],
      }),
  });
  const { body } = await postCaption({ caption: "Poha 🌼 Ingredients: 2 cups poha, 1 onion, peanuts, curry leaves" });
  assert.equal(body.recipe.caption_status, "ingredients_only");
  assert.equal(body.recipe.steps.length, 0);
  assert.equal(body.recipe.ingredients.length, 1);
});

test("too short, too long or missing captions are refused before any model call", async () => {
  const calls = installFakeFetch({});
  assert.equal((await postCaption({ caption: "chai" })).body.error.code, "caption_invalid");
  assert.equal((await postCaption({ caption: "x".repeat(5001) })).body.error.code, "caption_invalid");
  assert.equal((await postCaption({})).body.error.code, "caption_invalid");
  assert.equal(calls.length, 0);
});

test("budget cap applies to captions too", async () => {
  env.KV.store.set(`spend:${new Date().toISOString().slice(0, 10)}`, "5");
  const calls = installFakeFetch({});
  assert.equal((await postCaption({ caption: CAPTION })).body.error.code, "budget_exhausted");
  assert.equal(calls.length, 0);
});

test("normalizer in text-only mode drops timestamps even when the model sends them", () => {
  const r = normalizeRecipe(chai, { textOnly: true });
  assert.equal(r.ingredients[0].first_seen_s, null);
  assert.equal(r.ingredients[0].source, "caption");
  assert.deepEqual(r.video_notes, []);
});
