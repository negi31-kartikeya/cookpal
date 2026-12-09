// Regression: tmiGPrOiUQE showed "null" as the water quantity in a step while the
// ingredient list was right. Nothing the cook reads may say null/undefined/NaN.

import { test } from "node:test";
import assert from "node:assert/strict";
import { tidyText, isPlaceholder } from "../public/lib/text.js";
import { stepText, useAmount } from "../public/lib/stepText.js";
import { formatAmount } from "../public/lib/scale.js";
import { normalizeRecipe } from "../src/recipe.js";

// Every string in a value, recursively.
const allText = (value) =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(allText) : [];
const LEAK = /\b(null|undefined|NaN)\b/i;

test("a leaked placeholder in a sentence is replaced by the step's amount", () => {
  assert.equal(tidyText("Add null cups of water and boil.", [{ ingredient: "water", amount: "2 cups" }]), "Add 2 cups water and boil.");
  assert.equal(tidyText("Add undefined tsp salt.", [{ ingredient: "salt", amount: "1 tsp" }]), "Add 1 tsp salt.");
});

test("…or by '(amount not stated)' when the amount isn't known", () => {
  assert.equal(tidyText("Add null cups of water and boil.", [{ ingredient: "water", amount: null }]), "Add water (amount not stated) and boil.");
  assert.equal(tidyText("Pour null ml into the pan.", []), "Pour into the pan (amount not stated).");
  assert.equal(tidyText("null ml milk, then stir", [{ ingredient: "milk", amount: null }]), "Milk (amount not stated), then stir");
});

test("a stray placeholder that isn't an amount is just removed", () => {
  assert.equal(tidyText("Cumin seeds splutter. null", []), "Cumin seeds splutter.");
  assert.equal(tidyText("Stir until undefined thick.", []), "Stir until thick.");
});

test("normal text, naan and nan khatai are left alone", () => {
  for (const t of ["Add 2 cups of water.", "Serve with butter naan.", "Bake the Nan khatai until golden.", "Annul nothing."]) {
    assert.equal(tidyText(t, []), t);
  }
});

test("placeholders are no amount; formatting never prints them", () => {
  for (const v of [null, undefined, "null", " NULL ", "undefined", "NaN", "", "n/a", "none"]) assert.ok(isPlaceholder(v), String(v));
  for (const v of [0.5, "2-3", "a handful", "Naan"]) assert.ok(!isPlaceholder(v), String(v));
  assert.equal(formatAmount("null", "cup"), null);
  assert.equal(formatAmount("null", "to taste"), "to taste");
  assert.equal(formatAmount(2, "null"), "2");
  assert.equal(formatAmount(2, "undefined"), "2");
});

const rawRecipe = (stepUses, instruction = "Add null cups of water and bring to a boil.") => ({
  is_recipe: true,
  dish: "Masala oats",
  servings: { value: 1, source: "audio" },
  ingredients: [
    { name: "water", quantity: 2, unit: "cup", source: "audio", first_seen: "00:40" },
    { name: "salt", quantity: "null", unit: "null", source: "audio", first_seen: "00:50" },
  ],
  equipment: ["null"],
  steps: [{ n: 1, instruction, start: "00:40", uses: stepUses, doneness_cue: "null", source: "audio" }],
  tips: ["undefined"],
  video_notes: [{ at: "00:45", note: "null" }],
  uncertain: [],
});

test("the tmiGPrOiUQE case: step amount 'null' with the ingredient total known → the step shows the real amount", () => {
  const r = normalizeRecipe(rawRecipe([{ ingredient: "water", quantity: "null", unit: "cup" }]));
  assert.deepEqual(r.steps[0].uses[0], { ingredient: "water", quantity: 2, unit: "cup" });
  assert.equal(r.steps[0].instruction, "Add 2 cups water and bring to a boil.");
});

test("ingredient used twice without a step amount → '(amount not stated)', not a guess", () => {
  const raw = rawRecipe([{ ingredient: "water", quantity: null }]);
  raw.steps.push({ n: 2, instruction: "Add more water if it thickens.", start: "01:00", uses: [{ ingredient: "water", quantity: null }], source: "audio" });
  const r = normalizeRecipe(raw);
  assert.equal(r.steps[0].uses[0].quantity, null);
  assert.equal(r.steps[0].instruction, "Add water (amount not stated) and bring to a boil.");
});

test("no string anywhere in a normalised recipe says null, undefined or NaN", () => {
  const r = normalizeRecipe(rawRecipe([{ ingredient: "water", quantity: "null" }, { ingredient: "salt", quantity: "undefined" }]));
  const leaks = allText(r).filter((t) => LEAK.test(t));
  assert.deepEqual(leaks, []);
  assert.equal(r.ingredients.find((i) => i.name === "salt").quantity, null);
  assert.equal(r.ingredients.find((i) => i.name === "salt").unit, null);
  assert.deepEqual(r.equipment, []);
  assert.equal(r.steps[0].doneness_cue, null);
});

test("recipes cached before the fix are repaired when shown", () => {
  const cached = {
    ingredients: [{ name: "water", quantity: 2, unit: "cup" }],
    steps: [{ n: 1, instruction: "Add null cups of water.", uses: [{ ingredient: "water", quantity: "null", unit: "cup" }] }],
  };
  assert.equal(stepText(cached.steps[0], cached), "Add 2 cups water.");
  assert.deepEqual(useAmount({ ingredient: "water", quantity: null, unit: "cup" }, cached), { quantity: 2, unit: "cup" });
});
