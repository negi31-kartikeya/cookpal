import { isPlaceholder } from "./text.js";

// Servings scaling and kitchen-friendly quantities. Pure functions: used by the
// prep and cook screens, and unit-tested in Node (test/scale.test.js).

// ---------- Scaling ----------

// What the video makes, what you're cooking for, and the factor between them.
// If the video doesn't say how many it serves, nothing is scaled.
export function servingsFactor(recipe, prefs) {
  const base = recipe?.servings?.value ?? null;
  const target = base ? prefs?.servings ?? base : null;
  return { base, target, factor: base && target ? target / base : 1 };
}

// Scales a quantity (number or "2-3" range) by `factor`. Returns the same type.
export function scaleQuantity(quantity, factor) {
  if (quantity == null || factor === 1) return quantity;
  if (typeof quantity === "number") return quantity * factor;
  const range = /^\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(quantity));
  if (range) return [Number(range[1]) * factor, Number(range[2]) * factor];
  return quantity; // free text we can't scale, e.g. "a handful"
}

// Some things don't scale evenly with the batch. Returns a short tip, or null.
// These tips are general cooking knowledge, not from the video, and the UI labels them so.
const NON_LINEAR = [
  {
    match: /\b(salt|namak|chil+i|mirch|hing|asafoetida|pepper|garam masala)\b/i,
    tip: "Strong flavour: start with about ¾ of this, taste, then add more.",
  },
  {
    match: /\b(bay lea(f|ves)|tej ?patta|cloves?|laung|cardamom|elaichi|cinnamon|dalchini|star anise|peppercorns?|kali mirch)\b/i,
    tip: "Whole spice: kept at the video's amount.",
    keep: true,
  },
  {
    match: /\b(oil|ghee|butter|tel)\b/i,
    tip: "You may not need all of it: fat for frying doesn't grow with the batch.",
  },
  {
    match: /\b(baking soda|baking powder|eno|fruit salt|yeast)\b/i,
    tip: "Raising agents don't scale evenly. Scale with care.",
  },
];

export function scalingTip(ingredientName, factor) {
  return scalingRule(ingredientName, factor)?.tip ?? null;
}

// The factor to actually apply to an ingredient: whole spices stay as in the video.
export function factorFor(ingredientName, factor) {
  return scalingRule(ingredientName, factor)?.keep ? 1 : factor;
}

function scalingRule(ingredientName, factor) {
  if (factor === 1) return null;
  return NON_LINEAR.find((rule) => rule.match.test(ingredientName)) ?? null;
}

// ---------- Display ----------

const FRACTIONS = [
  [0.125, "⅛"],
  [0.25, "¼"],
  [1 / 3, "⅓"],
  [0.5, "½"],
  [2 / 3, "⅔"],
  [0.75, "¾"],
];

// Measuring spoons come in ¼, ½, 1; cups and katoris can be judged in thirds too.
const SPOON_UNITS = /^(tsp|teaspoons?|tbsp|tablespoons?)$/i;
const CUP_UNITS = /^(cups?|katori|katoris|glass(es)?)$/i;
const SPOON_FRACTIONS = [0.125, 0.25, 0.5, 0.75];
const CUP_FRACTIONS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75];
const WEIGHT_UNITS = /^(g|grams?|gm|ml|millilitres?|milliliters?)$/i;
const COUNT_UNITS = /^(pieces?|pcs?|whole|nos?|numbers?)$/i;

// Rounds to what a cook can actually measure for that unit.
export function roundForUnit(value, unit) {
  const u = String(unit ?? "").trim();
  if (SPOON_UNITS.test(u)) return nearestFraction(value, SPOON_FRACTIONS);
  if (CUP_UNITS.test(u)) return nearestFraction(value, CUP_FRACTIONS);
  if (WEIGHT_UNITS.test(u)) return value < 20 ? Math.round(value) : value < 100 ? roundTo(value, 5) : roundTo(value, 10);
  if (!u || COUNT_UNITS.test(u) || /^inch(es)?$/i.test(u)) return value < 3 ? Math.max(0.5, roundTo(value, 0.5)) : Math.round(value);
  return Math.round(value * 100) / 100;
}

function nearestFraction(value, allowed) {
  const whole = Math.floor(value);
  const rest = value - whole;
  let best = [0, Math.abs(rest)];
  for (const f of allowed) if (Math.abs(rest - f) < best[1]) best = [f, Math.abs(rest - f)];
  if (Math.abs(rest - 1) < best[1]) best = [1, 0];
  const rounded = whole + best[0];
  return rounded === 0 ? 0.125 : rounded; // never round a real amount down to nothing
}

const roundTo = (value, step) => Math.round(value / step) * step;

// 1.5 → "1½", 0.25 → "¼", 2 → "2", 12.5 → "12.5"
export function formatNumber(value) {
  const whole = Math.floor(value + 1e-9);
  const rest = value - whole;
  if (rest < 0.01) return String(whole);
  const fraction = FRACTIONS.find(([f]) => Math.abs(rest - f) < 0.01);
  if (fraction) return whole ? `${whole}${fraction[1]}` : fraction[1];
  return String(Math.round(value * 100) / 100);
}

// Full display text for a quantity + unit, e.g. "1½ tsp", "2–3", "to taste".
// Returns null when there is no amount to show.
export function formatAmount(quantity, unit, { round = false } = {}) {
  if (isPlaceholder(quantity)) quantity = null; // "null" text from the model is no amount, not an amount
  const u = isPlaceholder(unit) ? "" : String(unit).trim();
  if (quantity == null) return /^to taste$/i.test(u) ? "to taste" : null;

  const show = (n) => formatNumber(round ? roundForUnit(n, u) : n);
  let amount;
  if (Array.isArray(quantity)) amount = `${show(quantity[0])}–${show(quantity[1])}`;
  else if (typeof quantity === "number") amount = show(quantity);
  else amount = String(quantity).replace(/\s*-\s*/, "–");

  const unitText = !u || COUNT_UNITS.test(u) ? "" : ` ${pluralUnit(u, largest(quantity))}`;
  return amount + unitText;
}

// "2 cup" → "2 cups"; tsp, tbsp, g and ml stay as they are.
const PLURALS = { cup: "cups", katori: "katoris", glass: "glasses", inch: "inches", bowl: "bowls", handful: "handfuls" };
function pluralUnit(unit, amount) {
  return amount > 1 && PLURALS[unit.toLowerCase()] ? PLURALS[unit.toLowerCase()] : unit;
}

function largest(quantity) {
  if (Array.isArray(quantity)) return quantity[1];
  if (typeof quantity === "number") return quantity;
  const numbers = String(quantity).match(/\d+(\.\d+)?/g);
  return numbers ? Math.max(...numbers.map(Number)) : 0;
}
