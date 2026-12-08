// Video → recipe via Gemini (OpenRouter), cached in KV by video ID.
// Google fetches the YouTube video itself; our server never downloads it.

import { errors } from "./errors.js";
import { chatJson } from "./openrouter.js";
import { extractionText, PROMPT_VERSION } from "./prompts/extract.js";
import { normalizeRecipe } from "./recipe.js";

// Only Gemini on Google AI Studio accepts YouTube links (Vertex AI does not).
const YOUTUBE_PROVIDER = { order: ["google-ai-studio"], allow_fallbacks: false };
const EXTRACT_TIMEOUT_MS = 5 * 60 * 1000;

const cacheKey = (videoId) => `recipe:${PROMPT_VERSION}:${videoId}`;

export async function getCachedEntry(env, videoId) {
  return env.KV.get(cacheKey(videoId), "json");
}

// Returns the cache entry { video, recipe, extraction }. A video the model says
// is not a recipe is cached too (so nobody pays for it twice), then rejected.
export async function extractAndCache(env, { meta, canonicalUrl, video, precheckVerdict }) {
  const videoPart = { url: canonicalUrl };
  if (env.EXTRACT_PROCESSING) videoPart.processing = env.EXTRACT_PROCESSING; // "static" | "agentic"

  const res = await chatJson(env, {
    model: env.EXTRACT_MODEL,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: extractionText(meta) },
          { type: "video_url", video_url: videoPart },
        ],
      },
    ],
    provider: YOUTUBE_PROVIDER,
    timeoutMs: EXTRACT_TIMEOUT_MS,
    label: "extract",
    lookupMissingCost: true,
  });

  const recipe = normalizeRecipe(res.data, { durationSeconds: meta.durationSeconds });
  const entry = {
    prompt_version: PROMPT_VERSION,
    video,
    recipe,
    extraction: {
      model: res.model,
      cost_usd: res.costUsd,
      latency_ms: res.latencyMs,
      prompt_tokens: res.promptTokens,
      completion_tokens: res.completionTokens,
      precheck_verdict: precheckVerdict,
      extracted_at: new Date().toISOString(),
    },
  };
  await env.KV.put(cacheKey(meta.videoId), JSON.stringify(entry));

  console.log(
    JSON.stringify({
      event: "extraction",
      video_id: meta.videoId,
      is_recipe: recipe.is_recipe,
      cost_usd: res.costUsd,
      latency_ms: res.latencyMs,
      prompt_tokens: res.promptTokens,
      completion_tokens: res.completionTokens,
      duration_s: meta.durationSeconds,
      n_ingredients: recipe.ingredients?.length ?? 0,
      n_steps: recipe.steps?.length ?? 0,
      n_uncertain: recipe.uncertain?.length ?? 0,
    }),
  );

  return entry;
}

// A cached or fresh entry that turned out not to be a recipe becomes an error.
export function assertIsRecipe(entry) {
  if (entry.recipe?.is_recipe === false) throw errors.notARecipe(entry.recipe.rejection_reason);
  return entry;
}
