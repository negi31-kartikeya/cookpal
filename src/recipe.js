// Cleans the model's recipe JSON into the shape the frontend relies on, and
// enforces in code the prompt rules that can be checked mechanically, so a
// model slip can't present a guess as fact:
//   - "audio" / "on_screen" / "visual" need a timestamp, else → "ai_estimate"
//   - timestamps past the end of the video are dropped
//   - duplicate ingredients are merged; non-food items move to equipment
//   - step "uses" must name a listed ingredient
//   - placeholders leaked by the model ("null" as an amount, "Add null cups of water")
//     never reach the cook: amounts become missing, sentences are repaired
// Every correction adds a line to `uncertain`, so it stays visible.


import { isPlaceholder, tidyText } from "../public/lib/text.js";
import { stepText, useAmount } from "../public/lib/stepText.js";
export const INGREDIENT_SOURCES = ["audio", "on_screen", "description", "caption", "visual", "ai_estimate", "missing"];
const STEP_SOURCES = ["audio", "on_screen", "description", "caption", "visual", "ai_estimate"];
const VIDEO_SOURCES = ["audio", "on_screen", "visual"]; // claims that must point to a moment
// Most → least reliable; a merged line takes the least reliable of its parts.
const RELIABILITY = { audio: 0, on_screen: 0, description: 1, caption: 1, visual: 2, ai_estimate: 3, missing: 4 };

const NON_FOOD = /\b(charcoal|coal|foil|skewers?|toothpicks?|parchment|butter paper|cling ?film|muslin|cheesecloth|twine)\b/i;
const MAX_TIMER_SECONDS = 6 * 3600;
const MAX_NOTES = 15;

// textOnly: the recipe came from pasted text (an Instagram caption), not a video,
// so there are no timestamps, clips or video notes, whatever the model returned.
export function normalizeRecipe(raw, { durationSeconds = null, textOnly = false } = {}) {
  const uncertain = strings(raw?.uncertain);

  if (raw?.is_recipe === false) {
    return { is_recipe: false, rejection_reason: str(raw.rejection_reason) ?? "This doesn't look like a recipe video." };
  }

  const toSeconds = (value) => {
    if (textOnly) return null;
    const s = parseTimestamp(value);
    return s != null && durationSeconds != null && s > durationSeconds + 2 ? null : s;
  };

  // ---------- Ingredients ----------
  const equipment = strings(raw?.equipment);
  const byName = new Map();

  for (const item of Array.isArray(raw?.ingredients) ? raw.ingredients : []) {
    const name = str(item?.name);
    if (!name) continue;

    if (NON_FOOD.test(name)) {
      if (!equipment.some((e) => e.toLowerCase() === name.toLowerCase())) equipment.push(name);
      continue;
    }

    let source = INGREDIENT_SOURCES.includes(item.source) ? item.source : "ai_estimate";
    if (textOnly && VIDEO_SOURCES.includes(source)) source = "caption"; // no video was seen: it can only be the text
    const firstSeen = toSeconds(item.first_seen);
    if (VIDEO_SOURCES.includes(source) && firstSeen == null) {
      source = "ai_estimate";
      uncertain.push(`${name}: no moment in the video was given for it, so treat it as an estimate.`);
    }

    const ingredient = {
      name,
      local_name: str(item.local_name),
      quantity: source === "missing" ? null : quantity(item.quantity),
      unit: source === "missing" ? null : str(item.unit),
      source,
      first_seen_s: firstSeen,
    };

    const key = name.toLowerCase();
    if (byName.has(key)) mergeInto(byName.get(key), ingredient, uncertain);
    else byName.set(key, ingredient);
  }
  const ingredients = [...byName.values()];

  // ---------- Steps ----------
  const rawSteps = (Array.isArray(raw?.steps) ? raw.steps : []).filter((s) => str(s?.instruction));
  const newNumber = new Map(rawSteps.map((s, i) => [s.n, i + 1]));

  const steps = rawSteps.map((s, i) => {
    const start = toSeconds(s.start);
    let end = toSeconds(s.end);
    if (start != null && end != null && end < start) end = null;

    const uses = [];
    for (const use of Array.isArray(s.uses) ? s.uses : []) {
      const match = byName.get(String(use?.ingredient ?? "").trim().toLowerCase());
      if (!match) continue; // non-food moved to equipment, or a name the model didn't list
      uses.push({ ingredient: match.name, quantity: quantity(use.quantity), unit: str(use.unit) });
    }

    const timer = Number(s.timer_seconds);
    return {
      n: i + 1,
      instruction: String(s.instruction).trim(), // repaired below, once all uses are known
      start_s: start,
      end_s: end,
      uses,
      timer_seconds: Number.isFinite(timer) && timer > 0 && timer <= MAX_TIMER_SECONDS ? Math.round(timer) : null,
      doneness_cue: str(s.doneness_cue),
      parallel_with: (Array.isArray(s.parallel_with) ? s.parallel_with : [])
        .map((n) => newNumber.get(n))
        .filter((n) => n != null && n !== i + 1),
      source: textOnly ? "caption" : STEP_SOURCES.includes(s.source) ? s.source : "ai_estimate",
    };
  });

  // A use without an amount, for an ingredient used in this step only, gets the
  // ingredient's total. Then repair sentences like "Add null cups of water".
  const draft = { ingredients, steps };
  for (const step of steps) {
    step.uses = step.uses.map((u) => ({ ...u, ...useAmount(u, draft) }));
    step.instruction = stepText(step);
  }

  // ---------- Notes ----------
  const videoNotes = (!textOnly && Array.isArray(raw?.video_notes) ? raw.video_notes : [])
    .map((v) => ({ at_s: toSeconds(v?.at), note: str(v?.note) }))
    .filter((v) => v.note)
    .slice(0, MAX_NOTES);

  const servingsValue = Number(raw?.servings?.value);
  return {
    is_recipe: true,
    dish: str(raw?.dish) ?? "Recipe",
    language: str(raw?.language),
    has_narration: raw?.has_narration === true,
    servings: {
      value: Number.isFinite(servingsValue) && servingsValue > 0 ? servingsValue : null,
      source: INGREDIENT_SOURCES.includes(raw?.servings?.source) ? raw.servings.source : "missing",
    },
    total_time_minutes: positiveNumber(raw?.total_time_minutes),
    ingredients,
    equipment,
    steps,
    tips: strings(raw?.tips).slice(0, 10),
    video_notes: videoNotes,
    ...(textOnly ? { caption_status: ["full", "ingredients_only"].includes(raw?.caption_status) ? raw.caption_status : "full" } : {}),
    uncertain: [...new Set(uncertain)],
  };
}

function mergeInto(existing, next, uncertain) {
  const sameUnit = (existing.unit ?? "") === (next.unit ?? "");
  if (typeof existing.quantity === "number" && typeof next.quantity === "number" && sameUnit) {
    existing.quantity = round(existing.quantity + next.quantity);
  } else if (existing.quantity != null || next.quantity != null) {
    uncertain.push(
      `${existing.name}: listed twice (${describe(existing)} and ${describe(next)}); total not calculated.`,
    );
    existing.quantity = null;
    existing.unit = null;
  }
  if (RELIABILITY[next.source] > RELIABILITY[existing.source]) existing.source = next.source;
  if (next.first_seen_s != null && (existing.first_seen_s == null || next.first_seen_s < existing.first_seen_s)) {
    existing.first_seen_s = next.first_seen_s;
  }
  existing.local_name ??= next.local_name;
}

// "mm:ss" or "h:mm:ss" (minutes may exceed 59) → seconds; anything else → null.
export function parseTimestamp(value) {
  const m = /^(?:(\d+):)?(\d{1,3}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!m) return null;
  const [h, min, s] = [Number(m[1] ?? 0), Number(m[2]), Number(m[3])];
  return s < 60 ? h * 3600 + min * 60 + s : null;
}

function quantity(value) {
  if (isPlaceholder(value)) return null;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return round(value);
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) && n > 0 ? round(n) : value.trim().slice(0, 20); // "2-3" stays a range
  }
  return null;
}

function describe(ing) {
  return ing.quantity != null ? `${ing.quantity}${ing.unit ? ` ${ing.unit}` : ""}` : "no amount";
}

const str = (v) => (typeof v === "string" && !isPlaceholder(v) ? tidyText(v.trim()) || null : null);
const strings = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const positiveNumber = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const round = (n) => Math.round(n * 100) / 100;
