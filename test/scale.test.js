import { test } from "node:test";
import assert from "node:assert/strict";
import { servingsFactor, scaleQuantity, scalingTip, factorFor, roundForUnit, formatNumber, formatAmount } from "../public/lib/scale.js";

test("scales numbers and ranges; leaves free text alone", () => {
  assert.equal(scaleQuantity(0.5, 2), 1);
  assert.deepEqual(scaleQuantity("2-3", 2), [4, 6]);
  assert.equal(scaleQuantity("a handful", 2), "a handful");
  assert.equal(scaleQuantity(null, 2), null);
  assert.equal(scaleQuantity(3, 1), 3);
});

test("rounds to what a cook can measure", () => {
  assert.equal(roundForUnit(0.4, "tsp"), 0.5); // 0.5 tsp scaled by 4/5
  assert.equal(roundForUnit(1.2, "tsp"), 1.25);
  assert.equal(roundForUnit(0.05, "tsp"), 0.125, "never rounds a real amount to zero");
  assert.equal(roundForUnit(0.66, "cup"), 2 / 3);
  assert.equal(roundForUnit(0.4, "cup"), 1 / 3, "cups can be judged in thirds");
  assert.equal(roundForUnit(0.36, "tsp"), 0.25, "spoons stay in quarters");
  assert.equal(roundForUnit(2.4, "piece"), 2.5);
  assert.equal(roundForUnit(9.6, null), 10);
  assert.equal(roundForUnit(143, "g"), 140);
  assert.equal(roundForUnit(47, "ml"), 45);
  assert.equal(roundForUnit(7.4, "g"), 7);
});

test("formats fractions the way recipes write them", () => {
  assert.equal(formatNumber(1.5), "1½");
  assert.equal(formatNumber(0.25), "¼");
  assert.equal(formatNumber(2 / 3), "⅔");
  assert.equal(formatNumber(2), "2");
  assert.equal(formatNumber(12.3), "12.3");
});

test("formats amounts with units, ranges and 'to taste'", () => {
  assert.equal(formatAmount(1.5, "tsp"), "1½ tsp");
  assert.equal(formatAmount(3, "piece"), "3");
  assert.equal(formatAmount("2-3", "piece"), "2–3");
  assert.equal(formatAmount([2.4, 3.6], "piece", { round: true }), "2½–4");
  assert.equal(formatAmount(null, "to taste"), "to taste");
  assert.equal(formatAmount(null, null), null);
  assert.equal(formatAmount(0.4, "tsp", { round: true }), "½ tsp");
});

test("flags ingredients that don't scale evenly, only when scaling", () => {
  assert.match(scalingTip("salt", 2), /taste/);
  assert.match(scalingTip("green chilli", 0.5), /taste/);
  assert.match(scalingTip("bay leaves", 2), /Whole spice/);
  assert.match(scalingTip("ghee", 2), /fat/);
  assert.match(scalingTip("baking soda", 2), /Raising/);
  assert.equal(scalingTip("toor dal", 2), null);
  assert.equal(scalingTip("salt", 1), null);
});

test("whole spices keep the video's amount; everything else scales", () => {
  assert.equal(factorFor("bay leaves tej patta", 0.8), 1);
  assert.equal(factorFor("salt", 0.8), 0.8);
  assert.equal(factorFor("toor dal", 2), 2);
});

test("servings factor: scales only when the video says how many it serves", () => {
  assert.deepEqual(servingsFactor({ servings: { value: 5 } }, { servings: 4 }), { base: 5, target: 4, factor: 0.8 });
  assert.deepEqual(servingsFactor({ servings: { value: 5 } }, null), { base: 5, target: 5, factor: 1 });
  assert.deepEqual(servingsFactor({ servings: { value: null } }, { servings: 4 }), { base: null, target: null, factor: 1 });
});

test("units are pluralised where English needs it", () => {
  assert.equal(formatAmount(2, "cup"), "2 cups");
  assert.equal(formatAmount(1.75, "cup"), "1¾ cups");
  assert.equal(formatAmount(1, "cup"), "1 cup");
  assert.equal(formatAmount(0.5, "cup"), "½ cup");
  assert.equal(formatAmount("1-2", "inch"), "1–2 inches");
  assert.equal(formatAmount(2, "tsp"), "2 tsp");
  assert.equal(formatAmount(3, "katori"), "3 katoris");
});
