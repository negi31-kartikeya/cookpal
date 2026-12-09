// Loads a cached recipe by id: a YouTube video id, or "cap-…" for a recipe made
// from a pasted Instagram caption. Used by the chat and personalisation routes,
// which only ever work on recipes we extracted ourselves.

import { errors } from "./errors.js";
import { getCachedEntry } from "./extract.js";
import { isCaptionId, getCachedCaptionEntry } from "./caption.js";

export async function loadRecipeEntry(env, id) {
  if (typeof id !== "string") throw errors.badRequest("Missing recipe id.");
  const caption = isCaptionId(id);
  if (!caption && !/^[A-Za-z0-9_-]{11}$/.test(id)) throw errors.badRequest("Unknown recipe id.");
  const entry = caption ? await getCachedCaptionEntry(env, id) : await getCachedEntry(env, id);
  if (!entry || entry.recipe?.is_recipe === false) throw errors.notCached();
  return entry;
}
