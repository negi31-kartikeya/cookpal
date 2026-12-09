// POST /api/recipe {"url": "..."} → a stream of newline-delimited JSON events:
//
//   {"type":"status","stage":"checking"|"watching","message":"..."}
//   {"type":"video","video":{...},"likely_dish":"...","warnings":[...]}   (after the pre-check)
//   {"type":"heartbeat","elapsed_s":12}                                    (every 5 s while waiting)
//   {"type":"recipe","cached":true|false,"video":{...},"recipe":{...},"extraction":{...}}
//   {"type":"error","error":{"code","message","action","details"}}
//
// Streaming keeps the connection open and the user informed during the ~40–70 s
// extraction. If the user closes the tab, the Worker may be stopped: the AI call
// may still be billed and the result is lost (see README, known limits).

import { parseVideoLink } from "./youtube.js";
import { precheck, publicPrecheck } from "./precheck.js";
import { getCachedEntry, extractAndCache, assertIsRecipe } from "./extract.js";
import { checkBudget, recordSpend, claimVisitorSlot } from "./guard.js";
import { errors } from "./errors.js";
import { isCaptionId, getCachedCaptionEntry } from "./caption.js";

const HEARTBEAT_MS = 5000;

export function handleRecipeRequest(request, env, ctx) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  // Not awaited: if the browser has gone away, keep working so the result still gets cached.
  const send = (event) => writer.write(encoder.encode(JSON.stringify(event) + "\n")).catch(() => {});

  const work = run(request, env, send)
    .catch((err) => send({ type: "error", error: publicError(err) }))
    .finally(() => writer.close().catch(() => {}));
  ctx?.waitUntil?.(work);

  return new Response(readable, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function run(request, env, send) {
  const body = await request.json().catch(() => null);
  if (typeof body?.url !== "string") throw errors.badRequest('Send {"url": "<video link>"}.');

  send({ type: "status", stage: "checking", message: "Checking the link…" });
  const parsed = parseVideoLink(body.url); // Instagram → paste-caption error

  // 1. Cache: free, no limits apply.
  const cached = await getCachedEntry(env, parsed.videoId);
  if (cached) {
    assertIsRecipe(cached);
    console.log(JSON.stringify({ event: "cache_hit", video_id: parsed.videoId }));
    send({ type: "recipe", cached: true, video: cached.video, recipe: cached.recipe, extraction: publicExtraction(cached) });
    return;
  }

  // 2. Money is about to be spent: check the app-wide cap first.
  await checkBudget(env);

  let spent = 0;
  try {
    // 3. Cheap pre-check (metadata + text classifier).
    const pre = await precheck(env, body.url);
    spent += pre.classification.costUsd ?? 0;
    send({ type: "video", ...publicPrecheck(pre) });

    // 4. Per-visitor allowance, counted only for real extractions.
    await claimVisitorSlot(env, request);

    send({ type: "status", stage: "watching", message: "Watching the video and writing the recipe. This usually takes under a minute." });
    const started = Date.now();
    const heartbeat = setInterval(
      () => send({ type: "heartbeat", elapsed_s: Math.round((Date.now() - started) / 1000) }),
      HEARTBEAT_MS,
    );

    let entry;
    try {
      entry = await extractAndCache(env, {
        meta: pre.meta,
        canonicalUrl: pre.parsed.canonicalUrl,
        video: publicPrecheck(pre).video,
        precheckVerdict: pre.classification.verdict,
      });
    } finally {
      clearInterval(heartbeat);
    }
    spent += entry.extraction.cost_usd ?? 0;

    assertIsRecipe(entry);
    send({ type: "recipe", cached: false, video: entry.video, recipe: entry.recipe, extraction: publicExtraction(entry) });
  } catch (err) {
    spent += err.costUsd ?? 0; // failed calls can be billed too
    throw err;
  } finally {
    await recordSpend(env, spent).catch(() => {});
  }
}

// GET /api/recipe/<videoId> → the cached entry (for page reloads), never triggers extraction.
// Ids are YouTube video ids, or "cap-…" for recipes made from a pasted Instagram caption.
export async function getCachedRecipe(env, videoId) {
  const caption = isCaptionId(videoId);
  if (!caption && !/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw errors.invalidUrl();
  const entry = caption ? await getCachedCaptionEntry(env, videoId) : await getCachedEntry(env, videoId);
  if (!entry) throw errors.notCached();
  assertIsRecipe(entry);
  return { ok: true, video: entry.video, recipe: entry.recipe, extraction: publicExtraction(entry) };
}

function publicExtraction(entry) {
  const x = entry.extraction ?? {};
  return { model: x.model, cost_usd: x.cost_usd, latency_ms: x.latency_ms, extracted_at: x.extracted_at };
}

function publicError(err) {
  if (err?.code && typeof err.toJSON === "function") return err.toJSON();
  console.error(JSON.stringify({ event: "unhandled_error", where: "recipe_stream", message: err?.message }));
  return { code: "internal", message: "Something went wrong on our side. Please try again.", action: null, details: null };
}
