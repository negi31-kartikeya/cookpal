// POST /api/caption {"caption": "...", "url": "<optional Instagram link>"}
//
// Instagram's terms don't allow automated access, so CookPal never fetches
// anything from Instagram. The user pastes the reel's caption; we extract a
// text-only recipe from it, labelled "from the caption", with no clips or
// timestamps. The optional link is only stored so the recipe can link back to
// the reel; it is never requested.

import { errors } from "./errors.js";
import { chatJson } from "./openrouter.js";
import { captionMessages, CAPTION_PROMPT_VERSION } from "./prompts/caption.js";
import { normalizeRecipe } from "./recipe.js";
import { parseVideoLink } from "./youtube.js";
import { checkBudget, recordSpend, claimVisitorSlot } from "./guard.js";

const MIN_CHARS = 20;
const MAX_CHARS = 5000;

export const isCaptionId = (id) => /^cap-[0-9a-f]{12}$/.test(id);
const cacheKey = (id) => `caption:${CAPTION_PROMPT_VERSION}:${id}`;

export async function getCachedCaptionEntry(env, id) {
  return env.KV.get(cacheKey(id), "json");
}

export async function handleCaption(request, env, body) {
  const caption = cleanCaption(body?.caption);
  const reelUrl = instagramLink(body?.url);
  const id = await captionId(caption);

  // Same caption again: free, no limits.
  const cached = await getCachedCaptionEntry(env, id);
  if (cached) return respond(cached, true);

  await checkBudget(env);
  await claimVisitorSlot(env, request);

  let res;
  try {
    res = await chatJson(env, { model: env.CHEAP_MODEL, messages: captionMessages(caption), timeoutMs: 60_000, label: "caption" });
  } catch (err) {
    await recordSpend(env, err.costUsd).catch(() => {});
    throw err;
  }
  await recordSpend(env, res.costUsd).catch(() => {});

  const recipe = normalizeRecipe(res.data, { textOnly: true });
  const entry = {
    prompt_version: CAPTION_PROMPT_VERSION,
    video: {
      id,
      platform: "instagram_caption",
      title: recipe.dish ?? "Recipe from an Instagram caption",
      channel: null,
      thumbnail: null,
      duration_seconds: null,
      embeddable: false,
      source_url: reelUrl,
    },
    recipe,
    extraction: {
      model: res.model,
      cost_usd: res.costUsd,
      latency_ms: res.latencyMs,
      prompt_tokens: res.promptTokens,
      completion_tokens: res.completionTokens,
      extracted_at: new Date().toISOString(),
    },
  };
  await env.KV.put(cacheKey(id), JSON.stringify(entry)); // rejections too, so nobody pays twice

  console.log(
    JSON.stringify({
      event: "caption_extraction",
      id,
      is_recipe: recipe.is_recipe,
      caption_status: recipe.caption_status ?? "no_recipe",
      cost_usd: res.costUsd,
      latency_ms: res.latencyMs,
      chars: caption.length,
    }),
  );
  return respond(entry, false);
}

function respond(entry, cached) {
  if (entry.recipe?.is_recipe === false) throw errors.captionNoRecipe(entry.recipe.rejection_reason);
  const x = entry.extraction ?? {};
  return {
    ok: true,
    cached,
    video: entry.video,
    recipe: entry.recipe,
    extraction: { model: x.model, cost_usd: x.cost_usd, latency_ms: x.latency_ms, extracted_at: x.extracted_at },
  };
}

function cleanCaption(value) {
  if (typeof value !== "string") throw errors.captionInvalid("Paste the reel's caption first.");
  const text = value.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < MIN_CHARS) throw errors.captionInvalid("That caption is too short to hold a recipe. Paste the full caption, including the part under \"more\".");
  if (text.length > MAX_CHARS) throw errors.captionInvalid(`That's longer than a caption (${MAX_CHARS} characters at most). Paste just the reel's caption.`);
  return text;
}

// Only kept as a link back to the reel. Never fetched.
function instagramLink(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = parseVideoLink(value);
    return parsed.platform === "instagram" ? parsed.url : null;
  } catch {
    return null;
  }
}

// Same caption text → same id, so repeats hit the cache.
async function captionId(caption) {
  const normalized = caption.toLowerCase().replace(/\s+/g, " ");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized)));
  return "cap-" + [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
