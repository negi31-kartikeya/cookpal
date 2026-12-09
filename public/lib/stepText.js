// What a step uses and says, safe to show. Shared by the screens and the server.

import { tidyText, isPlaceholder } from "./text.js";
import { formatAmount } from "./scale.js";

// The amount for one use in a step. If the step doesn't give it but the
// ingredient is used in this step only, the ingredient's total is that amount.
export function useAmount(use, recipe) {
  const quantity = isPlaceholder(use.quantity) ? null : use.quantity; // "null" text counts as missing
  const unit = isPlaceholder(use.unit) ? null : use.unit;
  if (quantity != null || !recipe) return { quantity, unit };
  const usedOnce = recipe.steps.flatMap((s) => s.uses).filter((u) => u.ingredient === use.ingredient).length === 1;
  const ingredient = recipe.ingredients.find((i) => i.name === use.ingredient);
  return usedOnce && ingredient?.quantity != null
    ? { quantity: ingredient.quantity, unit: ingredient.unit }
    : { quantity: null, unit };
}

// The step's sentence: a leaked "null"/"undefined" is repaired with the step's
// own amount (as in the video), or "(amount not stated)".
export function stepText(step, recipe = null) {
  const amounts = (step?.uses ?? []).map((u) => {
    const { quantity, unit } = useAmount(u, recipe);
    return { ingredient: u.ingredient, amount: formatAmount(quantity, unit) };
  });
  return tidyText(step?.instruction ?? "", amounts);
}
