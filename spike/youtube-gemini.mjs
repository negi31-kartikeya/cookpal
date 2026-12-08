// Spike 1: can Gemini, called through OpenRouter, watch a YouTube recipe video
// from just its URL and return a recipe a home cook could follow?
// And what does that cost per video?
//
// Throwaway script, not app code. See spike/README.md.
//
// Run from the repo root:
//   node --env-file=.env spike/youtube-gemini.mjs [--model <id>] [--processing static|agentic] [url ...]
// With no URLs, it reads spike/links.txt.

import { readFile, writeFile, appendFile, mkdir, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// ---------- Config ----------

const SPIKE_DIR = path.dirname(fileURLToPath(import.meta.url));
const LINKS_FILE = path.join(SPIKE_DIR, "links.txt");
const PROMPT_FILE = path.join(SPIKE_DIR, "extraction-prompt.md");
const RESULTS_DIR = path.join(SPIKE_DIR, "results");
const SUMMARY_CSV = path.join(RESULTS_DIR, "summary.csv");

const OPENROUTER_API = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "google/gemini-2.5-flash";
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

// Only Gemini on Google AI Studio accepts YouTube links (Vertex AI does not),
// so Google models are pinned to that provider with no fallback.
const YOUTUBE_CAPABLE_PROVIDER = "google-ai-studio";

// Things that are used to cook but not eaten. They should be under equipment;
// finding one under ingredients means the prompt rule was ignored.
const NON_FOOD_WORDS = /\b(charcoal|coal|foil|skewers?|toothpicks?|parchment|butter paper|cling ?film|muslin|cheesecloth|string|twine)\b/i;

const CSV_COLUMNS = [
  "run_id", "video_id", "input_url", "model", "processing", "prompt_version",
  "status", "error", "latency_s",
  "prompt_tokens", "completion_tokens", "cost_usd", "cost_source", "provider", "finish_reason",
  "is_recipe", "dish", "language", "has_narration",
  "n_ingredients", "n_ingredients_missing_or_estimated",
  "n_duplicate_ingredients", "n_ingredients_without_evidence", "n_non_food_in_ingredients",
  "n_steps", "n_steps_with_timestamps", "n_step_uses_unmatched", "n_timers", "n_uncertain",
  "result_file",
];

// ---------- Options ----------

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    processing: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (flags.help) {
  console.log("Usage: node --env-file=.env spike/youtube-gemini.mjs [--model <id>] [--processing static|agentic] [url ...]");
  process.exit(0);
}

const API_KEY = process.env.OPENROUTER_API_KEY;
const MODEL = flags.model ?? process.env.SPIKE_MODEL ?? DEFAULT_MODEL;
const PROCESSING = flags.processing ?? process.env.SPIKE_PROCESSING ?? null;

if (!API_KEY) {
  exitWithError("OPENROUTER_API_KEY is not set. Run from the repo root with: node --env-file=.env spike/youtube-gemini.mjs");
}
if (PROCESSING && !["static", "agentic"].includes(PROCESSING)) {
  exitWithError(`--processing must be "static" or "agentic" (got "${PROCESSING}").`);
}

const authHeaders = { Authorization: `Bearer ${API_KEY}` };

// ---------- Main ----------

const runId = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
const prompt = await readFile(PROMPT_FILE, "utf8");
// Short hash of the prompt text, so results from different prompt versions can be told apart.
const promptVersion = createHash("sha256").update(prompt).digest("hex").slice(0, 8);
const urls = positionals.length > 0 ? positionals : await readLinksFile();

const videos = [];
for (const url of urls) {
  const videoId = youtubeVideoId(url);
  if (videoId) videos.push({ url, videoId });
  else console.log(`Skipping (not a YouTube video link): ${url}`);
}

if (videos.length === 0) {
  exitWithError("No YouTube links to process. Pass URLs as arguments or add them to spike/links.txt.");
}

await mkdir(RESULTS_DIR, { recursive: true });

await prepareSummaryCsv();

console.log(`Run ${runId} · model ${MODEL} · processing ${PROCESSING ?? "default"} · prompt ${promptVersion} · ${videos.length} video(s)\n`);

let totalCost = 0;
for (const [i, video] of videos.entries()) {
  const record = await processVideo(video);
  totalCost += record.cost_usd ?? 0;
  printLine(i + 1, videos.length, record);
}

console.log(`\nTotal cost this run: $${totalCost.toFixed(4)}`);
await printRemainingCredit();
console.log(`Results: ${path.relative(process.cwd(), RESULTS_DIR)}/  (summary.csv has one row per video)`);

// ---------- One video ----------

async function processVideo({ url, videoId }) {
  // Always send the canonical watch URL, so Shorts and youtu.be links behave the same.
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const record = {
    run_id: runId,
    video_id: videoId,
    input_url: url,
    video_url: videoUrl,
    model: MODEL,
    processing: PROCESSING ?? "default",
    prompt_version: promptVersion,
    status: "ok",
    error: null,
  };

  const started = performance.now();
  let response = null;
  try {
    response = await requestExtraction(videoUrl);
  } catch (err) {
    record.status = "error";
    record.error = err.name === "TimeoutError"
      ? `Timed out after ${REQUEST_TIMEOUT_MS / 1000} s`
      : `Request failed: ${err.message}`;
  }
  record.latency_s = round((performance.now() - started) / 1000, 1);

  if (response) {
    const { httpStatus, body } = response;
    const choice = body?.choices?.[0];
    record.http_status = httpStatus;
    record.generation_id = body?.id ?? null;
    record.provider = body?.provider ?? null;
    record.finish_reason = choice?.finish_reason ?? null;

    const apiError = body?.error ?? choice?.error;
    if (!body) {
      record.status = "error";
      record.error = `HTTP ${httpStatus}: response was not JSON`;
    } else if (apiError) {
      record.status = "error";
      record.error = `HTTP ${httpStatus}: ${apiError.message ?? JSON.stringify(apiError)}`;
    } else {
      try {
        record.recipe = parseModelJson(choice?.message?.content);
      } catch (err) {
        record.status = "parse_error";
        record.error = err.message;
      }
    }

    await fillUsageAndCost(record, body?.usage);
    record.raw_response = body; // kept for manual review; contains no credentials
  }

  Object.assign(record, qualitySignals(record.recipe));

  const fileName = `${runId}_${videoId}_${slug(MODEL)}_${record.processing}_p${promptVersion}.json`;
  record.result_file = fileName;
  await writeFile(path.join(RESULTS_DIR, fileName), JSON.stringify(record, null, 2));
  await appendSummaryRow(record);
  return record;
}

async function requestExtraction(videoUrl) {
  const video = { url: videoUrl };
  if (PROCESSING) video.processing = PROCESSING;

  const body = {
    model: MODEL,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "video_url", video_url: video },
      ],
    }],
    response_format: { type: "json_object" },
  };
  if (MODEL.startsWith("google/")) {
    body.provider = { order: [YOUTUBE_CAPABLE_PROVIDER], allow_fallbacks: false };
  }

  const res = await fetch(`${OPENROUTER_API}/chat/completions`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json", "X-Title": "CookPal spike" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  return { httpStatus: res.status, body: json };
}

// ---------- Cost ----------

async function fillUsageAndCost(record, usage) {
  record.prompt_tokens = usage?.prompt_tokens ?? null;
  record.completion_tokens = usage?.completion_tokens ?? null;
  record.cost_usd = usage?.cost ?? null;
  record.cost_source = record.cost_usd != null ? "usage" : "unknown";

  // Usage missing (e.g. some error responses): ask OpenRouter's generation endpoint.
  if (record.cost_usd == null && record.generation_id) {
    const gen = await lookupGeneration(record.generation_id);
    if (gen) {
      record.cost_usd = gen.total_cost ?? null;
      record.prompt_tokens ??= gen.tokens_prompt ?? null;
      record.completion_tokens ??= gen.tokens_completion ?? null;
      record.provider ??= gen.provider_name ?? null;
      if (record.cost_usd != null) record.cost_source = "generation";
    }
  }
}

async function lookupGeneration(id) {
  // Generation stats can take a moment to appear, so retry a few times.
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sleep(1500 * attempt);
    try {
      const res = await fetch(`${OPENROUTER_API}/generation?id=${encodeURIComponent(id)}`, { headers: authHeaders });
      if (res.ok) return (await res.json()).data ?? null;
    } catch {
      // retry
    }
  }
  return null;
}

async function printRemainingCredit() {
  try {
    const res = await fetch(`${OPENROUTER_API}/key`, { headers: authHeaders });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { data } = await res.json();
    // Only numbers are printed: the key's label can contain part of the key.
    const remaining = data?.limit_remaining;
    const limit = data?.limit;
    if (remaining == null) console.log(`Key usage so far: $${Number(data?.usage ?? 0).toFixed(4)} (no credit limit set)`);
    else console.log(`Key credit remaining: $${Number(remaining).toFixed(4)} of $${Number(limit).toFixed(2)}`);
  } catch (err) {
    console.log(`Could not fetch remaining credit (${err.message}).`);
  }
}

// ---------- Quality signals ----------

// Counts that can be checked without watching the video. Each one maps to a
// prompt rule; a non-zero value on the rule checks means the model ignored it.
function qualitySignals(recipe) {
  const ingredients = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
  const steps = Array.isArray(recipe?.steps) ? recipe.steps : [];
  const names = ingredients.map((ing) => normalizeName(ing.name));
  const nameSet = new Set(names);
  const stepUses = steps.flatMap((s) => (Array.isArray(s.uses) ? s.uses : []));

  return {
    is_recipe: recipe?.is_recipe ?? null,
    dish: recipe?.dish ?? null,
    language: recipe?.language ?? null,
    has_narration: recipe?.has_narration ?? null,
    n_ingredients: ingredients.length,
    n_ingredients_missing_or_estimated: ingredients.filter(
      (ing) => ing.source === "missing" || ing.source === "ai_estimate",
    ).length,
    // Rule: one line per ingredient.
    n_duplicate_ingredients: names.length - nameSet.size,
    // Rule: audio / on_screen / visual must come with a first_seen timestamp.
    n_ingredients_without_evidence: ingredients.filter(
      (ing) => ["audio", "on_screen", "visual"].includes(ing.source) && !isTimestamp(ing.first_seen),
    ).length,
    // Rule: what isn't eaten goes under equipment.
    n_non_food_in_ingredients: ingredients.filter((ing) => NON_FOOD_WORDS.test(ing.name ?? "")).length,
    n_steps: steps.length,
    n_steps_with_timestamps: steps.filter((s) => isTimestamp(s.start)).length,
    // Rule: each step use must name an ingredient from the list.
    n_step_uses_unmatched: stepUses.filter((use) => !nameSet.has(normalizeName(use.ingredient))).length,
    n_timers: steps.filter((s) => Number(s.timer_seconds) > 0).length,
    n_uncertain: Array.isArray(recipe?.uncertain) ? recipe.uncertain.length : 0,
  };
}

function normalizeName(name) {
  return String(name ?? "").trim().toLowerCase();
}

function isTimestamp(value) {
  return typeof value === "string" && /^(\d+:)?\d{1,3}:\d{2}$/.test(value.trim());
}

// ---------- Output ----------

function printLine(n, total, r) {
  const cost = r.cost_usd != null ? `$${r.cost_usd.toFixed(4)}` : "$?";
  const prefix = `[${n}/${total}] ${r.video_id}`;
  if (r.status !== "ok") {
    console.log(`✗ ${prefix}  ${r.status}: ${r.error} · ${r.latency_s}s · ${cost}`);
  } else if (r.is_recipe === false) {
    console.log(`– ${prefix}  rejected as not a recipe: ${r.recipe?.rejection_reason ?? "no reason given"} · ${r.latency_s}s · ${cost}`);
  } else {
    console.log(
      `✓ ${prefix}  ${r.dish ?? "?"} · ${r.language ?? "?"} · ` +
      `${r.n_ingredients} ingr (${r.n_ingredients_missing_or_estimated} missing/est) · ` +
      `${r.n_steps} steps (${r.n_steps_with_timestamps} timed) · ${r.n_timers} timers · ` +
      `${r.n_uncertain} uncertain · ${r.latency_s}s · ${cost}${ruleWarnings(r)}`,
    );
  }
}

function ruleWarnings(r) {
  const broken = [
    [r.n_duplicate_ingredients, "duplicate ingr"],
    [r.n_ingredients_without_evidence, "ingr without evidence"],
    [r.n_non_food_in_ingredients, "non-food in ingr"],
    [r.n_step_uses_unmatched, "step uses unmatched"],
  ].filter(([count]) => count > 0);
  return broken.length ? `  ⚠ ${broken.map(([count, label]) => `${count} ${label}`).join(", ")}` : "";
}

// Make sure summary.csv exists with the current columns. If an older run wrote
// different columns, keep that file under a new name instead of mixing the two.
async function prepareSummaryCsv() {
  const header = CSV_COLUMNS.join(",");
  const existing = await readFile(SUMMARY_CSV, "utf8").catch(() => null);
  if (existing !== null && existing.split("\n")[0] === header) return;
  if (existing !== null) {
    const oldName = `summary-before-${runId}.csv`;
    await rename(SUMMARY_CSV, path.join(RESULTS_DIR, oldName));
    console.log(`summary.csv columns changed; previous rows kept in results/${oldName}`);
  }
  await writeFile(SUMMARY_CSV, header + "\n");
}

async function appendSummaryRow(record) {
  await appendFile(SUMMARY_CSV, CSV_COLUMNS.map((col) => csvCell(record[col])).join(",") + "\n");
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// ---------- Helpers ----------

async function readLinksFile() {
  const text = await readFile(LINKS_FILE, "utf8").catch(() => "");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(/\s+/)[0]); // allow "url  # note"
}

function youtubeVideoId(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.)/, "");
  let id = null;
  if (host === "youtu.be") {
    id = url.pathname.slice(1);
  } else if (host === "youtube.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else id = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/)?.[1] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

function parseModelJson(content) {
  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("Model returned no content");
  }
  // Some models wrap JSON in ``` fences even when asked not to.
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`Model output is not valid JSON: ${err.message}`);
  }
}

function slug(text) {
  return text.replace(/[^A-Za-z0-9.-]+/g, "-");
}

function round(n, digits) {
  return Number(n.toFixed(digits));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function exitWithError(message) {
  console.error(message);
  process.exit(1);
}
