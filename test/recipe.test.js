import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeRecipe, parseTimestamp } from "../src/recipe.js";

const base = (overrides = {}) => ({
  is_recipe: true,
  dish: "Dal tadka",
  language: "Hinglish",
  has_narration: true,
  servings: { value: 3, source: "ai_estimate" },
  ingredients: [],
  equipment: [],
  steps: [],
  tips: [],
  video_notes: [],
  uncertain: [],
  ...overrides,
});

test("timestamps: mm:ss, long minutes and h:mm:ss", () => {
  assert.equal(parseTimestamp("01:23"), 83);
  assert.equal(parseTimestamp("75:05"), 4505);
  assert.equal(parseTimestamp("1:02:03"), 3723);
  assert.equal(parseTimestamp("1:75"), null);
  assert.equal(parseTimestamp(null), null);
});

test("a claim of 'from the video' without a timestamp is downgraded to an estimate", () => {
  const r = normalizeRecipe(
    base({ ingredients: [{ name: "salt", quantity: 1, unit: "tsp", source: "audio", first_seen: null }] }),
  );
  assert.equal(r.ingredients[0].source, "ai_estimate");
  assert.match(r.uncertain.join(" "), /salt: no moment in the video/);
});

test("description-only ingredients may have no timestamp", () => {
  const r = normalizeRecipe(
    base({ ingredients: [{ name: "kasuri methi", quantity: 1, unit: "tsp", source: "description", first_seen: null }] }),
  );
  assert.equal(r.ingredients[0].source, "description");
  assert.deepEqual(r.uncertain, []);
});

test("timestamps past the end of the video are dropped", () => {
  const r = normalizeRecipe(
    base({
      ingredients: [{ name: "ghee", quantity: 2, unit: "tbsp", source: "visual", first_seen: "09:00" }],
      steps: [{ n: 1, instruction: "Heat ghee.", start: "08:00", end: "08:30", uses: [] }],
    }),
    { durationSeconds: 402 },
  );
  assert.equal(r.ingredients[0].first_seen_s, null);
  assert.equal(r.ingredients[0].source, "ai_estimate", "no valid moment left, so it is an estimate");
  assert.equal(r.steps[0].start_s, null);
});

test("duplicate ingredients are merged: summed when possible, flagged otherwise", () => {
  const r = normalizeRecipe(
    base({
      ingredients: [
        { name: "Salt", quantity: 1, unit: "tsp", source: "audio", first_seen: "01:00" },
        { name: "salt", quantity: 0.5, unit: "tsp", source: "visual", first_seen: "00:30" },
        { name: "oil", quantity: 2, unit: "tbsp", source: "audio", first_seen: "00:10" },
        { name: "Oil", quantity: null, unit: null, source: "missing", first_seen: "03:00" },
      ],
    }),
  );
  const salt = r.ingredients.find((i) => i.name === "Salt");
  assert.equal(salt.quantity, 1.5);
  assert.equal(salt.source, "visual", "least reliable source wins");
  assert.equal(salt.first_seen_s, 30, "earliest moment wins");
  const oil = r.ingredients.find((i) => i.name === "oil");
  assert.equal(oil.quantity, null);
  assert.equal(oil.source, "missing");
  assert.match(r.uncertain.join(" "), /oil: listed twice/);
  assert.equal(r.ingredients.length, 2);
});

test("non-food items move to equipment and drop out of step uses", () => {
  const r = normalizeRecipe(
    base({
      ingredients: [
        { name: "charcoal", quantity: 1, unit: "piece", source: "visual", first_seen: "05:00" },
        { name: "ghee", quantity: 1, unit: "tsp", source: "audio", first_seen: "05:05" },
      ],
      steps: [{ n: 1, instruction: "Smoke with charcoal and ghee.", start: "05:00", uses: [{ ingredient: "charcoal" }, { ingredient: "ghee", quantity: 1, unit: "tsp" }] }],
    }),
  );
  assert.deepEqual(r.ingredients.map((i) => i.name), ["ghee"]);
  assert.ok(r.equipment.includes("charcoal"));
  assert.deepEqual(r.steps[0].uses.map((u) => u.ingredient), ["ghee"]);
});

test("missing quantities are forced to null even if the model filled them in", () => {
  const r = normalizeRecipe(
    base({ ingredients: [{ name: "hing", quantity: 0.25, unit: "tsp", source: "missing", first_seen: "02:00" }] }),
  );
  assert.equal(r.ingredients[0].quantity, null);
  assert.equal(r.ingredients[0].unit, null);
});

test("steps are renumbered and parallel_with follows the new numbers", () => {
  const r = normalizeRecipe(
    base({
      steps: [
        { n: 3, instruction: "Fry onions.", start: "01:00", parallel_with: [5] },
        { n: 5, instruction: "Chop tomatoes.", start: "01:10", parallel_with: [3, 99] },
        { n: 7, instruction: "", start: "01:20" },
      ],
    }),
  );
  assert.deepEqual(r.steps.map((s) => s.n), [1, 2]);
  assert.deepEqual(r.steps[0].parallel_with, [2]);
  assert.deepEqual(r.steps[1].parallel_with, [1]);
});

test("timers are kept only when positive and sane", () => {
  const r = normalizeRecipe(
    base({
      steps: [
        { n: 1, instruction: "Simmer.", timer_seconds: 300 },
        { n: 2, instruction: "Rest.", timer_seconds: 0 },
        { n: 3, instruction: "Ferment.", timer_seconds: 999999 },
      ],
    }),
  );
  assert.deepEqual(r.steps.map((s) => s.timer_seconds), [300, null, null]);
});

test("quantity ranges stay as text; numeric strings become numbers", () => {
  const r = normalizeRecipe(
    base({
      ingredients: [
        { name: "green chillies", quantity: "2-3", unit: "piece", source: "audio", first_seen: "01:00" },
        { name: "water", quantity: "2", unit: "cup", source: "audio", first_seen: "02:00" },
      ],
    }),
  );
  assert.equal(r.ingredients[0].quantity, "2-3");
  assert.equal(r.ingredients[1].quantity, 2);
});

test("video notes are capped and need text", () => {
  const notes = Array.from({ length: 20 }, (_, i) => ({ at: `00:${String(i).padStart(2, "0")}`, note: `note ${i}` }));
  const r = normalizeRecipe(base({ video_notes: [{ at: "00:01", note: "" }, ...notes] }));
  assert.equal(r.video_notes.length, 15);
  assert.equal(r.video_notes[0].note, "note 0");
});

test("a non-recipe answer becomes a small rejection object", () => {
  assert.deepEqual(normalizeRecipe({ is_recipe: false, rejection_reason: "A phone review." }), {
    is_recipe: false,
    rejection_reason: "A phone review.",
  });
});
