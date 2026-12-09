// POST /api/chat {"id": "<recipe id>", "messages": [{role, content}...], "step": 5, "servings": 4,
//                 "changes": [...], "note": "..."}   (changes/note: use the adapted recipe if one exists)
//
// Ask / Recover while cooking. The recipe comes from our cache, never from the
// browser, so answers are grounded in what was actually extracted. Each answer
// says where it came from ("video", "mixed" or "general"), and that claim is
// checked here: an answer can only say "from the video" if it points to a real
// step, ingredient or timestamp in the recipe. Otherwise it is shown as general
// cooking knowledge.

import { errors } from "./errors.js";
import { chatJson } from "./openrouter.js";
import { chatMessages } from "./prompts/chat.js";
import { parseTimestamp } from "./recipe.js";
import { loadRecipeEntry } from "./cache.js";
import { getCachedAdaptation } from "./adapt.js";
import { checkBudget, recordSpend, claimChatSlot } from "./guard.js";
import { servingsFactor, scaleQuantity, factorFor, formatAmount } from "../public/lib/scale.js";
import { stepText } from "../public/lib/stepText.js";
import { tidyText } from "../public/lib/text.js";

const MAX_TURNS = 6; // recent messages sent to the model
const MAX_MESSAGE_CHARS = 600;
const MAX_ANSWER_CHARS = 800;
const TIMESTAMP_TOLERANCE_S = 3;

export async function handleChat(request, env, body) {
  const original = await loadRecipeEntry(env, body?.id);
  // If the cook asked for changes (Jain, less oil...) and they've been applied, talk about that version.
  const adaptation = await getCachedAdaptation(env, original, body);
  const entry = adaptation ? { ...original, recipe: adaptation.recipe } : original;
  const history = cleanHistory(body?.messages);
  const { recipe } = entry;
  const step = Number.isInteger(body?.step) && body.step >= 1 && body.step <= recipe.steps.length ? body.step : null;
  const servings = Number.isFinite(body?.servings) && body.servings >= 1 && body.servings <= 20 ? body.servings : null;

  await checkBudget(env);
  await claimChatSlot(env, request);

  let res;
  try {
    res = await chatJson(env, {
      model: env.CHEAP_MODEL,
      messages: chatMessages({ context: buildContext(entry, step, servings), history }),
      timeoutMs: 20_000,
      label: "chat",
    });
  } catch (err) {
    await recordSpend(env, err.costUsd).catch(() => {});
    throw err;
  }
  await recordSpend(env, res.costUsd).catch(() => {});

  const reply = checkReply(res.data, entry);
  console.log(
    JSON.stringify({ event: "chat", id: entry.video.id, source: reply.source, cost_usd: res.costUsd, latency_ms: res.latencyMs }),
  );
  return { ok: true, ...reply };
}

function cleanHistory(messages) {
  if (!Array.isArray(messages) || !messages.length) throw errors.badRequest("Ask a question first.");
  const turns = messages
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_MESSAGE_CHARS) }));
  if (turns.at(-1)?.role !== "user") throw errors.badRequest("The last message must be the cook's question.");
  return turns;
}

// What the model sees: the recipe with amounts already scaled for the cook,
// so it quotes numbers instead of doing arithmetic.
export function buildContext(entry, step, servings) {
  const { recipe, video } = entry;
  const { base, target, factor } = servingsFactor(recipe, { servings });
  const amounts = (name, localName, quantity, unit) => {
    const asInSource = formatAmount(quantity, unit) ?? "not stated";
    if (factor === 1 || quantity == null) return { as_in_source: asInSource };
    const forYou = formatAmount(scaleQuantity(quantity, factorFor(`${name} ${localName ?? ""}`, factor)), unit, { round: true });
    return { as_in_source: asInSource, for_you: forYou };
  };
  const local = new Map(recipe.ingredients.map((i) => [i.name, i.local_name]));

  return {
    dish: recipe.dish,
    source_kind: video.platform === "instagram_caption" ? "Instagram caption (the video was not seen)" : "YouTube video",
    servings_in_source: base,
    cooking_for: target ?? base,
    current_step: step,
    ingredients: recipe.ingredients.map((i) => ({
      name: i.name,
      local_name: i.local_name,
      ...amounts(i.name, i.local_name, i.quantity, i.unit),
      source: i.source,
    })),
    equipment: recipe.equipment,
    steps: recipe.steps.map((s) => ({
      n: s.n,
      instruction: stepText(s, recipe), // repaired if an older cached recipe leaked "null" into it
      uses: s.uses.map((u) => ({ ingredient: u.ingredient, ...amounts(u.ingredient, local.get(u.ingredient), u.quantity, u.unit) })),
      timer_seconds: s.timer_seconds,
      doneness_cue: s.doneness_cue ? tidyText(s.doneness_cue) : null,
      at: clock(s.start_s),
    })),
    tips: recipe.tips,
    video_notes: recipe.video_notes.map((n) => ({ at: clock(n.at_s), note: n.note })),
    uncertain: recipe.uncertain,
  };
}

// Keep only evidence that exists in the recipe; no evidence → general knowledge.
export function checkReply(data, entry) {
  const { recipe, video } = entry;
  const answer = typeof data?.answer === "string" ? tidyText(data.answer.trim()).slice(0, MAX_ANSWER_CHARS) : "";
  if (!answer) throw errors.upstream("answer that");

  const steps = [...new Set((Array.isArray(data.steps) ? data.steps : []).map(Number))]
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= recipe.steps.length)
    .slice(0, 4);

  const byName = new Map(recipe.ingredients.map((i) => [i.name.toLowerCase(), i.name]));
  const ingredients = [...new Set((Array.isArray(data.ingredients) ? data.ingredients : [])
    .map((name) => byName.get(String(name).trim().toLowerCase()))
    .filter(Boolean))]
    .slice(0, 4);

  const known = [...recipe.steps.map((s) => s.start_s), ...recipe.video_notes.map((n) => n.at_s)].filter((t) => t != null);
  const requested = video.platform === "instagram_caption" ? null : parseTimestamp(data.video_at);
  const atS = requested != null && known.some((t) => Math.abs(t - requested) <= TIMESTAMP_TOLERANCE_S) ? requested : null;

  const claimed = ["video", "mixed", "general"].includes(data.source) ? data.source : "general";
  const hasEvidence = steps.length > 0 || ingredients.length > 0 || atS != null;
  const source = claimed !== "general" && !hasEvidence ? "general" : claimed;

  return { answer, source, steps, ingredients, at_s: atS };
}

function clock(seconds) {
  if (seconds == null) return null;
  const m = Math.floor(seconds / 60);
  return `${String(m).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
