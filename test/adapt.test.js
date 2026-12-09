import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { applyAdaptation, cleanRequests } from "../src/adapt.js";
import { PROMPT_VERSION } from "../src/prompts/extract.js";
import { fakeKV, installFakeFetch, silenceLogs, modelAnswer } from "./helpers.js";

const ID = "Mtrg3To4VCg";
const recipe = () => ({
  is_recipe: true,
  dish: "Dal tadka",
  servings: { value: 4, source: "audio" },
  ingredients: [
    { name: "toor dal", quantity: 1, unit: "cup", source: "audio", first_seen_s: 20 },
    { name: "onion", quantity: 1, unit: "piece", source: "visual", first_seen_s: 60 },
    { name: "garlic", quantity: 4, unit: "piece", source: "audio", first_seen_s: 70 },
    { name: "red chilli powder", quantity: 1, unit: "tsp", source: "on_screen", first_seen_s: 90 },
    { name: "ghee", quantity: 3, unit: "tbsp", source: "audio", first_seen_s: 100 },
  ],
  equipment: ["pressure cooker"],
  steps: [
    { n: 1, instruction: "Pressure cook the dal.", start_s: 20, uses: [{ ingredient: "toor dal", quantity: 1, unit: "cup" }], parallel_with: [2] },
    { n: 2, instruction: "Fry the onion and garlic in ghee.", start_s: 60, uses: [{ ingredient: "onion", quantity: 1, unit: "piece" }, { ingredient: "garlic", quantity: 4, unit: "piece" }, { ingredient: "ghee", quantity: 2, unit: "tbsp" }], parallel_with: [1] },
    { n: 3, instruction: "Add chilli powder, then the dal.", start_s: 90, uses: [{ ingredient: "red chilli powder", quantity: 1, unit: "tsp" }], parallel_with: [] },
    { n: 4, instruction: "Pour ghee and garlic tadka on top.", start_s: 120, uses: [{ ingredient: "ghee", quantity: 1, unit: "tbsp" }], parallel_with: [] },
  ],
  tips: [],
  video_notes: [],
  uncertain: [],
});

test("No onion-garlic: removes them, edits the step, adds hing, and flags a step that still mentions garlic", () => {
  const { recipe: r, results, warnings } = applyAdaptation(recipe(), [
    {
      request: "No onion-garlic",
      status: "applied",
      summary: "Removed the onion and garlic and added a pinch of hing.",
      ops: [
        { op: "remove_ingredient", name: "onion" },
        { op: "remove_ingredient", name: "Garlic" },
        { op: "add_ingredient", ingredient: { name: "asafoetida", local_name: "hing", quantity: 0.125, unit: "tsp" }, step: 2 },
        { op: "edit_step", n: 2, instruction: "Heat ghee and add a pinch of hing." },
      ],
    },
  ], ["No onion-garlic"]);

  assert.deepEqual(results, [{ request: "No onion-garlic", status: "applied", summary: "Removed the onion and garlic and added a pinch of hing." }]);
  assert.deepEqual(r.ingredients.map((i) => i.name), ["toor dal", "red chilli powder", "ghee", "asafoetida"]);
  const hing = r.ingredients.at(-1);
  assert.equal(hing.source, "adapted");
  assert.deepEqual(hing.adapted, { request: "No onion-garlic", kind: "added" });
  assert.deepEqual(r.steps[1].uses.map((u) => u.ingredient), ["ghee", "asafoetida"]);
  assert.equal(r.steps[1].original_instruction, "Fry the onion and garlic in ghee.");
  assert.equal(r.steps[1].source, "adapted");
  assert.deepEqual(warnings, ["Step 4 still mentions garlic: leave it out."], "step 4 wasn't edited");
});

test("Less spicy: set_quantity keeps the original and updates the step's amount", () => {
  const { recipe: r } = applyAdaptation(recipe(), [
    { request: "Less spicy", status: "applied", summary: "Halved the chilli powder.", ops: [{ op: "set_quantity", name: "red chilli powder", quantity: 0.5, unit: "tsp" }] },
  ], ["Less spicy"]);
  const chilli = r.ingredients.find((i) => i.name === "red chilli powder");
  assert.equal(chilli.quantity, 0.5);
  assert.deepEqual(chilli.original, { name: "red chilli powder", quantity: 1, unit: "tsp", source: "on_screen" });
  assert.equal(r.steps[2].uses[0].quantity, 0.5);
});

test("set_quantity on an ingredient used twice scales each use", () => {
  const { recipe: r } = applyAdaptation(recipe(), [
    { request: "less oil", status: "applied", summary: "Used less ghee.", ops: [{ op: "set_quantity", name: "ghee", quantity: 1.5, unit: "tbsp" }] },
  ], ["less oil"]);
  assert.deepEqual(r.steps.flatMap((s) => s.uses).filter((u) => u.ingredient === "ghee").map((u) => u.quantity), [1, 0.5]);
});

test("Jain on a potato dish: 'impossible' is reported and its edits are ignored", () => {
  const { recipe: r, results } = applyAdaptation(recipe(), [
    {
      request: "Jain",
      status: "impossible",
      summary: "Aloo paratha's filling is potato, which Jain cooking avoids. A raw-banana filling is the usual Jain alternative.",
      ops: [{ op: "remove_ingredient", name: "toor dal" }],
    },
  ], ["Jain"]);
  assert.equal(results[0].status, "impossible");
  assert.match(results[0].summary, /raw-banana/);
  assert.equal(r.ingredients.length, 5, "nothing changed");
});

test("edits that name things that don't exist are dropped; all-invalid means 'failed', not silently applied", () => {
  const { recipe: r, results } = applyAdaptation(recipe(), [
    { request: "No oven", status: "applied", summary: "Baked on the stove.", ops: [{ op: "edit_step", n: 9, instruction: "x" }, { op: "remove_ingredient", name: "cream" }, { op: "explode" }] },
  ], ["No oven"]);
  assert.equal(results[0].status, "failed");
  assert.match(results[0].summary, /couldn't work out/);
  assert.deepEqual(r, { ...recipe(), steps: recipe().steps }, "recipe unchanged");
});

test("a request the model skipped is reported as failed", () => {
  const { results } = applyAdaptation(recipe(), [], ["Pressure cooker"]);
  assert.equal(results[0].status, "failed");
});

test("not_needed is passed through", () => {
  const { results } = applyAdaptation(recipe(), [{ request: "no oven", status: "not_needed", summary: "This recipe doesn't use an oven." }], ["No oven"]);
  assert.deepEqual(results, [{ request: "No oven", status: "not_needed", summary: "This recipe doesn't use an oven." }]);
});

test("removing and adding steps renumbers them and keeps parallel_with pointing at the right steps", () => {
  const { recipe: r } = applyAdaptation(recipe(), [
    {
      request: "Pressure cooker",
      status: "applied",
      summary: "x",
      ops: [
        { op: "add_step", after: 0, instruction: "Rinse the dal." },
        { op: "add_step", after: 0, instruction: "Soak it for 10 minutes.", timer_seconds: 600 },
        { op: "remove_step", n: 3 },
      ],
    },
  ], ["Pressure cooker"]);
  assert.deepEqual(r.steps.map((s) => s.instruction), [
    "Rinse the dal.",
    "Soak it for 10 minutes.",
    "Pressure cook the dal.",
    "Fry the onion and garlic in ghee.",
    "Pour ghee and garlic tadka on top.",
  ]);
  assert.deepEqual(r.steps.map((s) => s.n), [1, 2, 3, 4, 5]);
  assert.deepEqual(r.steps[2].parallel_with, [4]);
  assert.deepEqual(r.steps[3].parallel_with, [3]);
  assert.equal(r.steps[1].timer_seconds, 600);
  assert.equal(r.steps[0].start_s, null, "added steps have no clip");
});

test("replace_ingredient renames uses and keeps the original", () => {
  const { recipe: r, warnings } = applyAdaptation(recipe(), [
    { request: "vegan", status: "applied", summary: "Oil instead of ghee.", ops: [{ op: "replace_ingredient", name: "ghee", with: { name: "oil", quantity: 3, unit: "tbsp" } }] },
  ], ["vegan"]);
  const oil = r.ingredients.find((i) => i.name === "oil");
  assert.equal(oil.original.name, "ghee");
  assert.equal(oil.adapted.kind, "replaced");
  assert.deepEqual(r.steps.flatMap((s) => s.uses).filter((u) => u.ingredient === "oil").map((u) => u.quantity), [null, null], "two uses: per-use amounts unknown");
  assert.deepEqual(warnings, ["Step 2 still says ghee: use oil instead.", "Step 4 still says ghee: use oil instead."]);
});

test("requests: only the three supported changes; free text and method changes are ignored", () => {
  assert.deepEqual(cleanRequests({ changes: ["Jain", "Make it poison", "No oven", "Pressure cooker", "Less spicy"], note: "less oil" }), ["Less spicy", "Jain"]);
  assert.throws(() => cleanRequests({ changes: ["No oven"], note: "less oil" }), { code: "bad_request" });
});

// ---------- Through the Worker ----------

let realFetch;
let env;
beforeEach(() => {
  realFetch = globalThis.fetch;
  silenceLogs();
  env = {
    KV: fakeKV({ [`recipe:${PROMPT_VERSION}:${ID}`]: JSON.stringify({ prompt_version: PROMPT_VERSION, video: { id: ID, platform: "youtube" }, recipe: recipe() }) }),
    OPENROUTER_API_KEY: "k",
    CHEAP_MODEL: "test/cheap",
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const post = async (path, body) => {
  const res = await worker.fetch(
    new Request(`https://cookpal.test${path}`, { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.4" }, body: JSON.stringify(body) }),
    env,
    {},
  );
  return { status: res.status, body: await res.json() };
};

const lessSpicy = { results: [{ request: "Less spicy", status: "applied", summary: "Halved the chilli powder.", ops: [{ op: "set_quantity", name: "red chilli powder", quantity: 0.5, unit: "tsp" }] }] };

test("POST /api/adapt applies, caches, and the chat then uses the adapted recipe", async () => {
  installFakeFetch({ openrouter: () => modelAnswer(lessSpicy) });
  const first = await post("/api/adapt", { id: ID, changes: ["Less spicy"] });
  assert.equal(first.status, 200);
  assert.equal(first.body.cached, false);
  assert.equal(first.body.recipe.ingredients[3].quantity, 0.5);

  let calls = installFakeFetch({});
  const again = await post("/api/adapt", { id: ID, changes: ["Less spicy"] });
  assert.equal(again.body.cached, true);
  assert.equal(calls.length, 0);

  calls = installFakeFetch({ openrouter: () => modelAnswer({ answer: "Use ½ tsp.", source: "video", ingredients: ["red chilli powder"] }) });
  await post("/api/chat", { id: ID, messages: [{ role: "user", content: "How much chilli?" }], changes: ["Less spicy"] });
  const context = JSON.parse(calls[0].body.messages[1].content.match(/<<<RECIPE\n([\s\S]*)\nRECIPE>>>/)[1]);
  assert.equal(context.ingredients.find((i) => i.name === "red chilli powder").as_in_source, "½ tsp");
  assert.equal(context.ingredients.find((i) => i.name === "red chilli powder").source, "adapted");
});

test("POST /api/adapt refuses unknown recipes and empty requests without a model call", async () => {
  const calls = installFakeFetch({});
  assert.equal((await post("/api/adapt", { id: "aaaaaaaaaaa", changes: ["Jain"] })).body.error.code, "not_cached");
  assert.equal((await post("/api/adapt", { id: ID, changes: [] })).status, 400);
  assert.equal(calls.length, 0);
});

test("'still mentions' ignores ingredients that are still in the recipe and groups names per step", () => {
  const base = recipe();
  base.ingredients.push({ name: "ginger", quantity: 1, unit: "inch", source: "audio", first_seen_s: 75 });
  base.steps[1].instruction = "Fry the onion, garlic and ginger in ghee.";
  const { warnings } = applyAdaptation(base, [
    {
      request: "Jain",
      status: "applied",
      summary: "x",
      ops: [
        { op: "remove_ingredient", name: "onion" },
        { op: "remove_ingredient", name: "garlic" },
        { op: "remove_ingredient", name: "ginger" },
        { op: "add_ingredient", ingredient: { name: "dry ginger powder", quantity: 0.25, unit: "tsp" }, step: 3 },
        { op: "edit_step", n: 3, instruction: "Add chilli powder and dry ginger powder, then the dal." },
      ],
    },
  ], ["Jain"]);
  assert.deepEqual(warnings, [
    "Step 2 still mentions onion, garlic and ginger: leave them out.",
    "Step 4 still mentions garlic: leave it out.",
  ]);
});
