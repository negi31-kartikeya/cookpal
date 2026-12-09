// Model output sometimes leaks a JSON placeholder into text: "Add null cups of
// water", or "null" as an amount. Nothing the cook reads should ever say null,
// undefined or NaN. Used by the server when cleaning a recipe and by the screens
// when showing one (so recipes cached before this fix are covered too).

// null/undefined in any case; NaN only exactly (so "naan" and "Nan khatai" are safe).
const LEAK_WORD = /\b(?:[Nn][Uu][Ll][Ll]|[Uu]ndefined|NaN)\b/;
const LEAK_WORDS = new RegExp(LEAK_WORD.source, "g");
const UNIT = "(?:cups?|tsp|tbsp|teaspoons?|tablespoons?|ml|millilit(?:re|er)s?|l|lit(?:re|er)s?|g|grams?|kg|katoris?|glass(?:es)?|pieces?|pinch(?:es)?|inch(?:es)?|handfuls?)";
const LEAK_AMOUNT = new RegExp(`${LEAK_WORD.source}(\\s+${UNIT}\\b)?(?:\\s+of\\b)?\\s*`, "g");

// A value that is really "no value": null, undefined, or text like "null".
export function isPlaceholder(value) {
  return value == null || (typeof value === "string" && (/^\s*(null|undefined|none|n\/a)?\s*$/i.test(value) || value.trim() === "NaN"));
}

// Repairs a sentence with a leaked placeholder. `amounts` are this step's uses as
// [{ ingredient, amount }] (amount: display text such as "2 cups", or null):
//   "Add null cups of water" → "Add 2 cups water"                (amount known)
//                            → "Add water (amount not stated)"   (amount unknown)
//   "Cumin seeds splutter. null"  → "Cumin seeds splutter."      (not an amount: removed)
export function tidyText(text, amounts = []) {
  if (typeof text !== "string") return "";
  if (!LEAK_WORD.test(text)) return text;

  const unstated = [];
  let fixed = text.replace(LEAK_AMOUNT, (match, unit, offset, whole) => {
    const rest = whole.slice(offset + match.length).toLowerCase();
    const use = amounts.find((a) => a?.ingredient && rest.startsWith(a.ingredient.toLowerCase()));
    if (use?.amount) return `${use.amount} `;
    // Only an amount that leaked (a unit or an ingredient follows) gets the note;
    // a stray "null" anywhere else is simply removed.
    if (use || unit) unstated.push(use?.ingredient ?? null);
    return "";
  });

  for (const name of unstated) {
    const at = name ? fixed.toLowerCase().indexOf(name.toLowerCase()) : -1;
    fixed =
      at >= 0
        ? `${fixed.slice(0, at + name.length)} (amount not stated)${fixed.slice(at + name.length)}`
        : fixed.replace(/\s*([.!?])?\s*$/, (_, stop) => ` (amount not stated)${stop ?? ""}`);
  }

  fixed = fixed.replace(LEAK_WORDS, "").replace(/\s{2,}/g, " ").replace(/\s+([,.;:!?)])/g, "$1").trim();
  return fixed.charAt(0).toUpperCase() + fixed.slice(1);
}
