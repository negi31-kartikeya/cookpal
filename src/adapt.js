// POST /api/adapt {"id": "<recipe id>", "changes": ["Less spicy" | "No onion-garlic" | "Jain", ...]}
//
// Deliberately narrow: only changes whose outcome is predictable (amounts, leaving
// ingredients out). Method changes (no oven, pressure cooker) and free text were
// removed: CookPal can't vouch that an untested method works, so those questions
// go to the chat, where answers are labelled as general knowledge.
//
// Personalisation on top of the faithful recipe. The model returns, per request,
// a status (applied / not_needed / impossible), a one-line summary and a list of
// edits. This file applies the edits to a copy of the recipe and checks them:
// edits naming an ingredient or step that doesn't exist are dropped, every
// changed item is marked "adapted" with the request that caused it (never shown
// as coming from the video), and steps that still mention a removed ingredient
// are flagged. Results are cached per recipe + requests.

import { errors } from "./errors.js";
import { chatJson } from "./openrouter.js";
import { adaptMessages, ADAPT_PROMPT_VERSION } from "./prompts/adapt.js";
import { loadRecipeEntry } from "./cache.js";
import { checkBudget, recordSpend, claimChatSlot } from "./guard.js";
import { isPlaceholder, tidyText } from "../public/lib/text.js";

export const CHANGE_CHIPS = ["Less spicy", "No onion-garlic", "Jain"];
const MAX_TIMER_SECONDS = 6 * 3600;

export async function handleAdapt(request, env, body) {
  const entry = await loadRecipeEntry(env, body?.id);
  const requests = cleanRequests(body);
  const key = await adaptationKey(entry, requests);

  const cached = await env.KV.get(key, "json");
  if (cached) return { ok: true, cached: true, ...publicAdaptation(cached) };

  await checkBudget(env);
  await claimChatSlot(env, request); // counts against the same daily allowance as questions

  let res;
  try {
    res = await chatJson(env, {
      model: env.ADAPT_MODEL || env.CHEAP_MODEL,
      messages: adaptMessages({ recipe: modelView(entry.recipe), requests }),
      timeoutMs: 30_000,
      label: "adapt",
    });
  } catch (err) {
    await recordSpend(env, err.costUsd).catch(() => {});
    throw err;
  }
  await recordSpend(env, res.costUsd).catch(() => {});

  const adapted = applyAdaptation(entry.recipe, res.data?.results, requests);
  const stored = { requests, ...adapted, cost_usd: res.costUsd, created_at: new Date().toISOString() };
  await env.KV.put(key, JSON.stringify(stored));

  console.log(
    JSON.stringify({
      event: "adapt",
      id: entry.video.id,
      requests,
      statuses: adapted.results.map((r) => r.status),
      warnings: adapted.warnings.length,
      cost_usd: res.costUsd,
      latency_ms: res.latencyMs,
    }),
  );
  return { ok: true, cached: false, ...publicAdaptation(stored) };
}

// For the chat: the adapted recipe for these requests, if one was already made.
export async function getCachedAdaptation(env, entry, body) {
  let requests;
  try {
    requests = cleanRequests(body);
  } catch {
    return null; // no changes requested
  }
  return env.KV.get(await adaptationKey(entry, requests), "json");
}

const publicAdaptation = (a) => ({ requests: a.requests, results: a.results, warnings: a.warnings, recipe: a.recipe });

export function cleanRequests(body) {
  const requests = Array.isArray(body?.changes) ? CHANGE_CHIPS.filter((c) => body.changes.includes(c)) : [];
  if (!requests.length) throw errors.badRequest("Choose a change.");
  return requests;
}

async function adaptationKey(entry, requests) {
  const material = JSON.stringify([entry.video.id, entry.prompt_version, requests.map((r) => r.toLowerCase())]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material)));
  const hash = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `adapt:${ADAPT_PROMPT_VERSION}:${entry.video.id}:${hash}`;
}

// What the model sees: just what it needs to plan edits.
function modelView(recipe) {
  return {
    dish: recipe.dish,
    servings: recipe.servings?.value ?? null,
    ingredients: recipe.ingredients.map(({ name, local_name, quantity, unit }) => ({ name, local_name, quantity, unit })),
    equipment: recipe.equipment,
    steps: recipe.steps.map(({ n, instruction, uses, timer_seconds, doneness_cue }) => ({ n, instruction, uses, timer_seconds, doneness_cue })),
  };
}

// ---------- Applying edits ----------

export function applyAdaptation(original, rawResults, requests) {
  const recipe = structuredClone(original);
  recipe.steps.forEach((s) => (s._id = s.n)); // the model refers to steps by their original number
  const removed = []; // { name, request, replacedBy? } for the "still mentioned" check
  const results = [];

  for (const request of requests) {
    const raw = (Array.isArray(rawResults) ? rawResults : []).find(
      (r) => typeof r?.request === "string" && r.request.trim().toLowerCase() === request.toLowerCase(),
    );
    let status = ["applied", "not_needed", "impossible"].includes(raw?.status) ? raw.status : "failed";
    let summary = typeof raw?.summary === "string" && raw.summary.trim() ? raw.summary.trim().slice(0, 300) : null;

    if (status === "applied") {
      const ops = Array.isArray(raw.ops) ? raw.ops : [];
      const appliedCount = ops.filter((op) => applyOp(recipe, op, request, removed)).length;
      if (!appliedCount) status = "failed";
    }
    if (status === "failed") summary = "CookPal couldn't work out this change, so the recipe is unchanged for it.";
    results.push({ request, status, summary: summary ?? defaultSummary(status) });
  }

  finishSteps(recipe);
  const warnings = stillMentioned(recipe, removed);
  return { recipe, results, warnings };
}

function applyOp(recipe, op, request, removed) {
  const ingredient = (name) => recipe.ingredients.find((i) => i.name.toLowerCase() === String(name ?? "").trim().toLowerCase());
  const step = (n) => recipe.steps.find((s) => s._id === Number(n) && !s._removed);
  const usesOf = (name) => recipe.steps.flatMap((s) => s.uses.filter((u) => u.ingredient === name));
  const mark = { request };

  switch (op?.op) {
    case "remove_ingredient": {
      const ing = ingredient(op.name);
      if (!ing) return false;
      recipe.ingredients = recipe.ingredients.filter((i) => i !== ing);
      recipe.steps.forEach((s) => (s.uses = s.uses.filter((u) => u.ingredient !== ing.name)));
      removed.push({ name: ing.name, request });
      return true;
    }
    case "replace_ingredient": {
      const ing = ingredient(op.name);
      const name = text(op.with?.name);
      if (!ing || !name) return false;
      const uses = usesOf(ing.name);
      const quantity = amount(op.with.quantity);
      const unit = text(op.with.unit);
      removed.push({ name: ing.name, request, replacedBy: name });
      uses.forEach((u) => {
        u.ingredient = name;
        u.quantity = uses.length === 1 ? quantity : null;
        u.unit = uses.length === 1 ? unit : null;
      });
      Object.assign(ing, {
        original: { name: ing.name, quantity: ing.quantity, unit: ing.unit, source: ing.source },
        name,
        local_name: text(op.with.local_name),
        quantity,
        unit,
        source: "adapted",
        adapted: { ...mark, kind: "replaced" },
      });
      return true;
    }
    case "set_quantity": {
      const ing = ingredient(op.name);
      const quantity = amount(op.quantity);
      if (!ing || quantity == null) return false;
      const unit = text(op.unit) ?? ing.unit;
      const uses = usesOf(ing.name);
      const ratio = typeof ing.quantity === "number" && typeof quantity === "number" && unit === ing.unit ? quantity / ing.quantity : null;
      uses.forEach((u) => {
        if (uses.length === 1) Object.assign(u, { quantity, unit });
        else if (ratio && typeof u.quantity === "number") u.quantity = Math.round(u.quantity * ratio * 100) / 100;
        else Object.assign(u, { quantity: null, unit: null });
      });
      ing.original ??= { name: ing.name, quantity: ing.quantity, unit: ing.unit, source: ing.source };
      Object.assign(ing, { quantity, unit, source: "adapted", adapted: { ...mark, kind: "quantity" } });
      return true;
    }
    case "add_ingredient": {
      const name = text(op.ingredient?.name);
      if (!name || ingredient(name)) return false;
      const added = {
        name,
        local_name: text(op.ingredient.local_name),
        quantity: amount(op.ingredient.quantity),
        unit: text(op.ingredient.unit),
        source: "adapted",
        first_seen_s: null,
        adapted: { ...mark, kind: "added" },
      };
      recipe.ingredients.push(added);
      step(op.step)?.uses.push({ ingredient: name, quantity: added.quantity, unit: added.unit });
      return true;
    }
    case "edit_step": {
      const s = step(op.n);
      const instruction = text(op.instruction);
      if (!s || !instruction) return false;
      s.original_instruction ??= s.instruction;
      Object.assign(s, {
        instruction,
        timer_seconds: timer(op.timer_seconds),
        doneness_cue: op.doneness_cue === undefined ? s.doneness_cue : text(op.doneness_cue),
        source: "adapted",
        adapted: mark, // the step's clip still shows the original method
      });
      return true;
    }
    case "remove_step": {
      const s = step(op.n);
      if (!s) return false;
      s._removed = true;
      return true;
    }
    case "add_step": {
      const instruction = text(op.instruction);
      const after = Number(op.after);
      if (!instruction || !Number.isInteger(after)) return false;
      let index = after === 0 ? 0 : recipe.steps.findIndex((s) => s._id === after) + 1;
      if (index === 0 && after !== 0) return false; // no such step
      while (recipe.steps[index] && recipe.steps[index]._id === null) index++; // keep several additions in order
      recipe.steps.splice(index, 0, {
        _id: null,
        n: null,
        instruction,
        start_s: null,
        end_s: null,
        uses: [],
        timer_seconds: timer(op.timer_seconds),
        doneness_cue: text(op.doneness_cue),
        parallel_with: [],
        source: "adapted",
        adapted: mark,
      });
      return true;
    }
    default:
      return false;
  }
}

// Renumber after removals/additions; parallel_with pointed at original numbers.
function finishSteps(recipe) {
  const kept = recipe.steps.filter((s) => !s._removed);
  const newNumber = new Map(kept.filter((s) => s._id !== null).map((s) => [s._id, kept.indexOf(s) + 1]));
  kept.forEach((s, i) => {
    s.parallel_with = (s.parallel_with ?? []).map((n) => newNumber.get(n)).filter((n) => n != null && n !== i + 1);
    s.n = i + 1;
    delete s._id;
    delete s._removed;
  });
  recipe.steps = kept;
}

function stillMentioned(recipe, removed) {
  const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const currentNames = recipe.ingredients.map((i) => i.name);
  const warnings = [];
  for (const s of recipe.steps) {
    const left = []; // removed ingredients this step still mentions
    for (const { name, replacedBy } of removed) {
      // Ignore mentions that are part of an ingredient still in the recipe ("dry ginger powder" isn't "ginger").
      let instruction = s.instruction;
      for (const current of currentNames) {
        if (current.toLowerCase() !== name.toLowerCase() && current.toLowerCase().includes(name.toLowerCase())) {
          instruction = instruction.replace(new RegExp(escape(current), "gi"), "");
        }
      }
      if (!new RegExp(`\\b${escape(name)}\\b`, "i").test(instruction)) continue;
      if (replacedBy) warnings.push(`Step ${s.n} still says ${name}: use ${replacedBy} instead.`);
      else left.push(name);
    }
    if (left.length) {
      const names = left.length === 1 ? left[0] : `${left.slice(0, -1).join(", ")} and ${left.at(-1)}`;
      warnings.push(`Step ${s.n} still mentions ${names}: leave ${left.length === 1 ? "it" : "them"} out.`);
    }
  }
  return warnings;
}

function defaultSummary(status) {
  return {
    applied: "Changed.",
    not_needed: "This recipe already fits.",
    impossible: "This change can't be made to this recipe.",
  }[status];
}

const text = (v) => (typeof v === "string" && !isPlaceholder(v) ? tidyText(v.trim()).slice(0, 300) || null : null);
const timer = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= MAX_TIMER_SECONDS ? Math.round(Number(v)) : null);
function amount(v) {
  if (isPlaceholder(v)) return null;
  if (typeof v === "number" && v > 0) return Math.round(v * 100) / 100;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : v.trim().slice(0, 20);
  }
  return null;
}
