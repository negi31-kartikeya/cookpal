// Cheap checks before spending money on video extraction:
//   1. parse the link (Instagram → paste-caption fallback)
//   2. free metadata: unavailable, live, too long
//   3. a tiny text-only model call on title + description: reject only a clear non-recipe
// Steps 1–2 are free. Step 3 costs a small fraction of a cent.

import { errors } from "./errors.js";
import { parseVideoLink, fetchYouTubeMetadata } from "./youtube.js";
import { chatJson } from "./openrouter.js";
import { precheckMessages } from "./prompts/precheck.js";

export async function precheck(env, link) {
  const parsed = parseVideoLink(link);
  if (parsed.platform === "instagram") throw errors.instagramPasteCaption();

  const meta = await fetchYouTubeMetadata(env, parsed.videoId);
  const warnings = [];

  if (meta.live) throw errors.liveStream();

  const maxMinutes = Number(env.MAX_VIDEO_MINUTES ?? 30);
  if (meta.durationSeconds != null && meta.durationSeconds > maxMinutes * 60) {
    throw errors.tooLong(Math.round(meta.durationSeconds / 60), maxMinutes);
  }
  if (meta.durationSeconds == null) warnings.push("duration_unknown");
  if (meta.ageRestricted) warnings.push("age_restricted");
  if (!meta.embeddable) warnings.push("not_embeddable");

  const classification = await classify(env, meta);
  if (classification.verdict === "not_recipe") {
    const err = errors.notARecipe(classification.reason);
    err.costUsd = classification.costUsd; // still counts toward today's spend
    throw err;
  }
  if (classification.failed) warnings.push("classifier_unavailable");

  console.log(
    JSON.stringify({
      event: "precheck",
      video_id: meta.videoId,
      metadata_source: meta.source,
      duration_s: meta.durationSeconds,
      verdict: classification.verdict,
      cost_usd: classification.costUsd,
      latency_ms: classification.latencyMs,
    }),
  );

  return { parsed, meta, classification, warnings };
}

// Fails open: if the cheap model errors, we let the video through as "unsure"
// rather than block a real recipe because of a pre-check problem.
async function classify(env, meta) {
  try {
    const res = await chatJson(env, {
      model: env.CHEAP_MODEL,
      messages: precheckMessages(meta),
      timeoutMs: 15_000,
      label: "precheck",
    });
    const verdict = ["recipe", "not_recipe", "unsure"].includes(res.data?.verdict) ? res.data.verdict : "unsure";
    return {
      verdict,
      reason: typeof res.data?.reason === "string" ? res.data.reason : null,
      dish: typeof res.data?.dish === "string" ? res.data.dish : null,
      descriptionHasRecipe: res.data?.description_has_recipe === true,
      costUsd: res.costUsd,
      latencyMs: res.latencyMs,
      failed: false,
    };
  } catch {
    return { verdict: "unsure", reason: null, dish: null, descriptionHasRecipe: false, costUsd: null, latencyMs: null, failed: true };
  }
}

// What the browser gets back: enough to show "Found: <title>" before extraction.
// The description stays on the server.
export function publicVideo(meta) {
  return {
    id: meta.videoId,
    title: meta.title,
    channel: meta.channel,
    thumbnail: meta.thumbnail,
    duration_seconds: meta.durationSeconds,
    embeddable: meta.embeddable,
  };
}

export function publicPrecheck({ meta, classification, warnings }) {
  return {
    ok: true,
    platform: "youtube",
    video: publicVideo(meta),
    likely_dish: classification.dish,
    verdict: classification.verdict,
    warnings,
  };
}
