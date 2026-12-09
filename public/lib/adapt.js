// Which version of a recipe to show: as in the video, or adjusted for the cook's
// changes (Jain, less oil...). Prep, cook mode and the chat all go through here,
// so they always agree. Adjusted versions come from POST /api/adapt and are kept
// for the browser session; the server caches them too.

import { session } from "./store.js";
import { adaptRecipe } from "./api.js";

// Deliberately narrow: changes whose outcome is predictable. Method changes and
// free text go to the chat instead, where answers are labelled as general knowledge.
export const CHANGES = ["Less spicy", "No onion-garlic", "Jain"];

const pending = new Map(); // recipe id → { key, promise }

export function requestsOf(prefs) {
  return (prefs?.changes ?? []).filter((c) => CHANGES.includes(c)); // ignores anything from older versions
}

const keyOf = (prefs) => {
  const requests = requestsOf(prefs);
  return requests.length ? JSON.stringify(requests.map((r) => r.toLowerCase())) : null;
};

// { recipe, status: "none" | "loading" | "ready" | "error", requests, adaptation?, error?, showOriginal? }
export function currentRecipe(ctx, id, entry) {
  const prefs = ctx.prefsFor(id) ?? {};
  const key = keyOf(prefs);
  const requests = requestsOf(prefs);
  if (!key) return { recipe: entry.recipe, status: "none", requests };

  const saved = session.get(`adapt:${id}`);
  if (saved?.key !== key) return { recipe: entry.recipe, status: "loading", requests };
  if (saved.error) return { recipe: entry.recipe, status: "error", requests, error: saved.error };

  const showOriginal = session.get(`original:${id}`) === true;
  return { recipe: showOriginal ? entry.recipe : saved.data.recipe, status: "ready", requests, adaptation: saved.data, showOriginal };
}

// Fetches the adjusted recipe if the current changes don't have one yet. Never throws.
export function ensureAdaptation(ctx, id) {
  const prefs = ctx.prefsFor(id) ?? {};
  const key = keyOf(prefs);
  if (!key || session.get(`adapt:${id}`)?.key === key) return Promise.resolve();
  if (pending.get(id)?.key === key) return pending.get(id).promise;

  const promise = adaptRecipe({ id, changes: requestsOf(prefs) })
    .then((data) => session.set(`adapt:${id}`, { key, data }))
    .catch((error) => session.set(`adapt:${id}`, { key, error: { code: error.code, message: error.message } }))
    .finally(() => pending.delete(id));
  pending.set(id, { key, promise });
  return promise;
}

export function retryAdaptation(ctx, id) {
  session.set(`adapt:${id}`, null);
  return ensureAdaptation(ctx, id);
}

export function setShowOriginal(id, value) {
  session.set(`original:${id}`, value);
}

// What the chat should send so the server talks about the same version the cook sees.
export function chatChanges(ctx, id, entry) {
  const view = currentRecipe(ctx, id, entry);
  if (view.status !== "ready" || view.showOriginal) return {};
  return { changes: view.requests };
}
