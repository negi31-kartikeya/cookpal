// Prep screen: what you need before you start, in the order you'll use it.
//   - servings: what the video makes (and how we know), editable; quantities scale live
//   - every amount says where it came from, and links to the moment in the video
//   - a tick-off checklist (kept for this browser session)
//   - things the AI wasn't sure about, shown rather than hidden
//   - the cook's changes (Jain, less oil...): what changed, what couldn't, and a toggle back to the original

import { html, mount, $, $$, formatClock } from "../lib/dom.js";
import { getRecipe } from "../lib/api.js";
import { session } from "../lib/store.js";
import { servingsFactor, scaleQuantity, scalingTip, factorFor, formatAmount } from "../lib/scale.js";
import { CHANGES, currentRecipe, ensureAdaptation, retryAdaptation, setShowOriginal } from "../lib/adapt.js";
import { stepText } from "../lib/stepText.js";
import { tidyText } from "../lib/text.js";

const MIN_SERVINGS = 1;
const MAX_SERVINGS = 20;

const SERVINGS_SOURCE = {
  audio: "said in the video",
  on_screen: "shown in the video",
  visual: "judging by what's shown",
  description: "from the video's description",
  caption: "from the caption",
  ai_estimate: "our estimate",
};

export async function render(root, ctx, videoId) {
  const entry = await loadEntry(root, ctx, videoId);
  if (!entry) return;
  const { video } = entry;
  const view = currentRecipe(ctx, videoId, entry); // as in the video, or adjusted for the cook's changes
  const { recipe } = view;
  const here = location.hash;

  const prefs = ctx.prefsFor(videoId) ?? {};
  let { base, target } = servingsFactor(recipe, prefs);
  const lastStep = session.get(`step:${videoId}`); // where cook mode was left, if anywhere
  const fromCaption = video.platform === "instagram_caption";
  const checked = new Set(session.get(`checked:${videoId}`, []));
  const groups = groupByFirstUse(recipe);

  mount(
    root,
    html`
      <main class="screen prep">
        <a class="back" href="#/">New recipe</a>
        <header class="prep-head">
          <h1 class="dish">${recipe.dish}</h1>
          <p class="facts">
            ${recipe.total_time_minutes ? html`<span>About ${recipe.total_time_minutes} min</span>` : ""}
            ${recipe.steps.length ? html`<span>${recipe.steps.length} steps</span>` : ""}
            ${languageNote(recipe, fromCaption) ? html`<span>${languageNote(recipe, fromCaption)}</span>` : ""}
          </p>
          ${fromCaption
            ? video.source_url
              ? html`<a class="source-video" href="${video.source_url}" target="_blank" rel="noopener">
                  <span><span class="source-channel">From an Instagram caption</span>
                  <span class="source-watch">Open the reel on Instagram</span></span>
                </a>`
              : html`<p class="source-channel">From an Instagram caption</p>`
            : html`<a class="source-video" href="${watchUrl(video.id)}" target="_blank" rel="noopener">
                ${video.thumbnail ? html`<img src="${video.thumbnail}" alt="" width="64" height="48" />` : ""}
                <span><span class="source-channel">${video.channel || "Original video"}</span>
                <span class="source-watch">Watch the original on YouTube</span></span>
              </a>`}
        </header>

        ${fromCaption
          ? html`<p class="caption-banner">
              <strong>From the caption, not the video.</strong> CookPal hasn't seen this reel, so there are no clips or
              timestamps, and amounts are only what the caption says.
            </p>`
          : ""}

        <a class="ask-cta" href="#/r/${video.id}/ask">Have a question about this recipe? Ask</a>

        <section class="servings-panel" aria-labelledby="servings-h">
          <h2 id="servings-h" class="visually-hidden">Servings</h2>
          <div id="servings-info"></div>
        </section>

        ${changesPanel(view, entry)}
        ${changesEditor(prefs)}

        <section class="ingredients" aria-labelledby="ingredients-h">
          <div class="section-head">
            <h2 id="ingredients-h">Ingredients</h2>
            <span class="ready-count" id="ready-count" aria-live="polite"></span>
          </div>
          <p class="section-note">${recipe.steps.length ? "In the order you'll use them. " : ""}Tick each one as you set it out.</p>
          <div id="ingredient-list"></div>
          <button type="button" class="text-button" id="clear-ticks">Clear ticks</button>
        </section>

        ${recipe.equipment.length
          ? html`<section aria-labelledby="equipment-h">
              <h2 id="equipment-h">You'll also need</h2>
              <ul class="equipment">${recipe.equipment.map((e) => html`<li>${e}</li>`)}</ul>
            </section>`
          : ""}

        ${recipe.uncertain.length
          ? html`<details class="unsure">
              <summary>Double-check before you cook (${recipe.uncertain.length})</summary>
              <p class="section-note">CookPal wasn't sure about these. ${fromCaption ? "The reel" : "The video"} is the final word.</p>
              <ul>${recipe.uncertain.map((u) => html`<li>${tidyText(u)}</li>`)}</ul>
            </details>`
          : ""}

        ${notesSection(recipe, video)}

        <div class="start-bar">
          ${!recipe.steps.length
            ? html`<p class="no-steps">The caption doesn't include the method, so there are no steps to cook from. The ingredients above are what it lists.</p>`
            : lastStep > 1 && lastStep <= recipe.steps.length
            ? html`<a class="primary button" href="#/r/${video.id}/cook/${lastStep}">Continue cooking at step ${lastStep}</a>`
            : html`<a class="primary button" href="#/r/${video.id}/cook/1">Start cooking</a>`}
        </div>
      </main>
    `,
  );

  const draw = () => {
    const factor = base && target ? target / base : 1;
    const adjusted = view.status === "ready" && !view.showOriginal;
    mount($("#servings-info", root), servingsInfo(recipe, base, target, factor, fromCaption ? "caption" : "video", adjusted));
    mount($("#ingredient-list", root), ingredientList(groups, recipe, video, factor, checked));
    updateCount();
    wireServings();
  };

  const updateCount = () => {
    const total = recipe.ingredients.length;
    const ready = recipe.ingredients.filter((i) => checked.has(i.name)).length;
    $("#ready-count", root).textContent = ready === total && total ? "All set" : `${ready} of ${total} ready`;
  };

  const wireServings = () => {
    $$("#servings-info [data-step]", root).forEach((button) =>
      button.addEventListener("click", () => {
        target = Math.min(MAX_SERVINGS, Math.max(MIN_SERVINGS, target + Number(button.dataset.step)));
        ctx.savePrefs(videoId, { ...ctx.prefsFor(videoId), servings: target });
        draw();
        $(`#servings-info [data-step="${button.dataset.step}"]`, root)?.focus(); // keep keyboard place
      }),
    );
  };

  // One listener for all checkboxes (the list is re-rendered when servings change).
  $("#ingredient-list", root).addEventListener("change", (event) => {
    const box = event.target.closest("input[type=checkbox]");
    if (!box) return;
    if (box.checked) checked.add(box.value);
    else checked.delete(box.value);
    box.closest(".ingredient").classList.toggle("is-ready", box.checked);
    session.set(`checked:${videoId}`, [...checked]);
    updateCount();
  });

  $("#clear-ticks", root).addEventListener("click", () => {
    checked.clear();
    session.set(`checked:${videoId}`, []);
    draw();
  });

  wireChanges(root, ctx, videoId, here);
  draw();

  // Changes asked for but not applied yet: fetch, then redraw if we're still here.
  if (view.status === "loading") {
    ensureAdaptation(ctx, videoId).then(() => {
      if (location.hash === here) render(root, ctx, videoId);
    });
  }
}

// ---------- Loading ----------

export async function loadEntry(root, ctx, videoId) {
  const known = ctx.recipes.get(videoId);
  if (known) return known;
  mount(root, html`<main class="screen"><p class="muted">Loading recipe…</p></main>`);
  try {
    const entry = await getRecipe(videoId);
    ctx.recipes.set(videoId, entry);
    return entry;
  } catch (err) {
    mount(
      root,
      html`<main class="screen">
        <section class="problem" role="alert"><h1>Recipe not found</h1><p>${err.message}</p></section>
        <div class="actions"><a class="primary button" href="#/">Paste a link</a></div>
      </main>`,
    );
    return null;
  }
}

// ---------- Servings ----------

function servingsInfo(recipe, base, target, factor, origin, adjusted = false) {
  if (!base) {
    return html`<p class="servings-text">The ${origin} doesn't say how many this serves, so amounts are exactly as in the ${origin}.</p>`;
  }
  const estimated = recipe.servings.source === "ai_estimate" || recipe.servings.source === "visual";
  return html`
    <div class="servings-row">
      <span class="servings-label" id="cook-for">Cooking for</span>
      <div class="stepper" role="group" aria-labelledby="cook-for">
        <button type="button" data-step="-1" aria-label="One person fewer">−</button>
        <output aria-live="polite">${target}</output>
        <button type="button" data-step="1" aria-label="One person more">+</button>
      </div>
    </div>
    <p class="servings-text">
      ${origin === "caption" ? "The recipe" : "The video"} makes ${estimated ? "about " : ""}${base} (${SERVINGS_SOURCE[recipe.servings.source] ?? `from the ${origin}`}).
      ${factor !== 1
        ? html`<strong>Amounts below are scaled for ${target}.</strong>`
        : `Amounts below are as in the ${origin}${adjusted ? ", except where your changes are marked" : ""}.`}
    </p>
    ${factor >= 1.5
      ? html`<p class="servings-text muted">Cooking times and pressure-cooker whistles stay about the same. A bigger batch may need a bigger pot.</p>`
      : factor <= 0.6
        ? html`<p class="servings-text muted">A smaller batch can cook faster, so start checking earlier.</p>`
        : ""}
  `;
}

// ---------- The cook's changes ----------

const STATUS_LABEL = { applied: "Changed", not_needed: "Already fits", impossible: "Can't do", failed: "Couldn't do" };

function changesPanel(view, entry) {
  if (view.status === "none") {
    return html`<p class="changes-open"><button type="button" class="text-button" data-edit-changes>Adjust this recipe: less spicy, no onion-garlic, Jain</button></p>`;
  }
  const asked = view.requests.join(", ");
  if (view.status === "loading") {
    return html`<section class="changes-panel" aria-live="polite"><p class="changes-loading">Adjusting for ${asked}…</p></section>`;
  }
  if (view.status === "error") {
    return html`<section class="changes-panel" role="alert">
      <p>Couldn't adjust for ${asked}: ${view.error?.message ?? "something went wrong"} Showing the recipe as it is.</p>
      <div class="changes-actions">
        <button type="button" class="secondary button" data-retry-adapt>Try again</button>
        <button type="button" class="text-button" data-edit-changes>Edit changes</button>
      </div>
    </section>`;
  }

  const { results, warnings } = view.adaptation;
  const adaptedNames = new Set(view.adaptation.recipe.ingredients.flatMap((i) => [i.name, i.original?.name]));
  const removed = entry.recipe.ingredients.map((i) => i.name).filter((n) => !adaptedNames.has(n));
  return html`<section class="changes-panel" aria-labelledby="changes-h">
    <h2 id="changes-h">Your changes</h2>
    <ul class="change-results">
      ${results.map(
        (r) => html`<li class="result result-${r.status}">
          <p><strong>${r.request}</strong> <span class="result-status">${STATUS_LABEL[r.status] ?? r.status}</span></p>
          <p class="result-summary">${r.summary}</p>
        </li>`,
      )}
    </ul>
    ${removed.length ? html`<p class="removed">Removed: ${removed.join(", ")}</p>` : ""}
    ${warnings.length ? html`<ul class="change-warnings">${warnings.map((w) => html`<li>${w}</li>`)}</ul>` : ""}
    ${view.showOriginal
      ? html`<p class="changes-note">Showing the recipe as in the original.</p>`
      : html`<p class="untested"><strong>Not tested: taste as you go.</strong> Changed items are marked; they're CookPal's suggestions, not from the original.</p>`}
    ${view.requests.includes("Jain") ? jainNote() : ""}
    <div class="changes-actions">
      <button type="button" class="secondary button" data-toggle-original>${view.showOriginal ? "Show my adjusted recipe" : "Show the original"}</button>
      <button type="button" class="text-button" data-edit-changes>Edit changes</button>
    </div>
  </section>`;
}

// Shown whenever Jain is asked for, including when it can't be done.
const jainNote = () =>
  html`<p class="changes-note">Jain practices vary between families and communities. Check these changes against what you follow.</p>`;

function changesEditor(prefs) {
  const chosen = new Set(prefs.changes ?? []);
  return html`<form class="changes-editor" id="changes-editor" hidden>
    <p class="field-label">Adjust this recipe</p>
    <div class="chips">
      ${CHANGES.map((c) => html`<button type="button" class="chip" aria-pressed="${String(chosen.has(c))}">${c}</button>`)}
    </div>
    <p class="changes-note">For other questions (no oven, a pressure cooker, swaps), use Ask: answers say when they're general cooking knowledge.</p>
    <div class="changes-actions">
      <button type="submit" class="primary">Apply changes</button>
      <button type="button" class="text-button" data-cancel-changes>Cancel</button>
    </div>
  </form>`;
}

function wireChanges(root, ctx, videoId, here) {
  const editor = $("#changes-editor", root);
  const rerender = () => {
    if (location.hash === here) render(root, ctx, videoId);
  };

  $$("[data-edit-changes]", root).forEach((b) =>
    b.addEventListener("click", () => {
      editor.hidden = false;
      editor.querySelector(".chip")?.focus();
    }),
  );
  $("[data-cancel-changes]", root)?.addEventListener("click", () => (editor.hidden = true));
  $$(".chip", editor).forEach((chip) =>
    chip.addEventListener("click", () => chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"))),
  );
  editor.addEventListener("submit", (event) => {
    event.preventDefault();
    const changes = $$(".chip", editor).filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.textContent);
    ctx.savePrefs(videoId, { ...ctx.prefsFor(videoId), changes });
    setShowOriginal(videoId, false);
    rerender();
  });

  $("[data-toggle-original]", root)?.addEventListener("click", () => {
    setShowOriginal(videoId, !currentRecipe(ctx, videoId, ctx.recipes.get(videoId)).showOriginal);
    rerender();
  });
  $("[data-retry-adapt]", root)?.addEventListener("click", () => {
    retryAdaptation(ctx, videoId);
    rerender();
  });
}

// ---------- Ingredients ----------

// Groups ingredients under the first step that uses them, in cooking order.
function groupByFirstUse(recipe) {
  const firstStep = new Map();
  for (const step of recipe.steps) {
    for (const use of step.uses) if (!firstStep.has(use.ingredient)) firstStep.set(use.ingredient, step);
  }
  const groups = new Map();
  for (const ingredient of recipe.ingredients) {
    const step = firstStep.get(ingredient.name) ?? null;
    const key = step ? step.n : Infinity;
    if (!groups.has(key)) groups.set(key, { step, items: [] });
    groups.get(key).items.push(ingredient);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}

function ingredientList(groups, recipe, video, factor, checked) {
  // One list; each step is a quiet divider row inside it.
  return html`
    <ul class="ingredient-items">
      ${groups.map(
        (group) => html`
          ${groups.length > 1 || group.step
            ? html`<li class="group-head" aria-hidden="true">${group.step ? `Step ${group.step.n}: ${stepText(group.step, recipe)}` : "Also listed"}</li>`
            : ""}
          ${group.items.map((ing) => ingredientRow(ing, recipe, video, factor, checked.has(ing.name)))}
        `,
      )}
    </ul>
  `;
}

function ingredientRow(ing, recipe, video, factor, isReady) {
  const id = `ing-${slug(ing.name)}`;
  const fullName = `${ing.name} ${ing.local_name ?? ""}`;
  const amount = amountText(ing, recipe, factorFor(fullName, factor));
  const asInVideo = ing.source === "adapted" ? null : formatAmount(ing.quantity, ing.unit);
  const original = factor !== 1 && asInVideo && asInVideo !== amount.text ? asInVideo : null; // only if it changed
  const tip = scalingTip(fullName, factor);

  return html`
    <li class="ingredient ${isReady ? "is-ready" : ""}">
      <input type="checkbox" id="${id}" value="${ing.name}" ${isReady ? "checked" : ""} />
      <label for="${id}">
        <span class="amount ${amount.kind}">${amount.text}</span>
        <span class="ing-name">${ing.name}${ing.local_name && ing.local_name.toLowerCase() !== ing.name.toLowerCase()
          ? html` <span class="local-name">${ing.local_name}</span>`
          : ""}</span>
      </label>
      <p class="provenance">
        ${provenance(ing, video)}${original ? html`<span class="was">${original} in the ${video.platform === "instagram_caption" ? "caption" : "video"}</span>` : ""}
      </p>
      ${tip ? html`<p class="scaling-tip"><span class="tip-label">Scaling tip:</span> ${tip}</p>` : ""}
    </li>
  `;
}

// What to show as the amount: the scaled total, a per-step breakdown when the
// total is unknown, or an honest "amount not stated".
function amountText(ing, recipe, factor) {
  const total = formatAmount(scaleQuantity(ing.quantity, factor), ing.unit, { round: factor !== 1 });
  if (total) return { text: total, kind: ing.source === "ai_estimate" ? "is-estimate" : "" };

  const uses = recipe.steps.flatMap((s) => s.uses).filter((u) => u.ingredient === ing.name);
  const parts = uses
    .filter((u) => u.quantity != null)
    .map((u) => formatAmount(scaleQuantity(u.quantity, factor), u.unit, { round: factor !== 1 }));
  if (parts.length) {
    const unmeasured = uses.some((u) => u.quantity == null);
    return { text: parts.join(" + ") + (unmeasured ? ", plus some unmeasured" : ""), kind: "is-partial" };
  }
  return { text: "Amount not stated", kind: "is-missing" };
}

function provenance(ing, video) {
  const at = ing.first_seen_s;
  const link = (label) =>
    at != null
      ? html`<a href="${watchUrl(video.id, at)}" target="_blank" rel="noopener" aria-label="${label} at ${formatClock(at)}, opens YouTube">${label} at ${formatClock(at)}</a>`
      : html`<span>${label}</span>`;

  switch (ing.source) {
    case "audio":
      return link("Said");
    case "on_screen":
      return link("Shown on screen");
    case "visual":
      return link("Seen");
    case "caption":
      return html`<span>From the caption</span>`;
    case "description":
      return html`<span>From the video's description</span>`;
    case "ai_estimate":
      return html`<span class="badge badge-estimate">Estimated</span>${at != null ? html` ${link("seen")}` : ""}`;
    case "adapted":
      return adaptedNote(ing, video);
    case "missing":
      if (video.platform === "instagram_caption") return html`<span>Named in the caption, without an amount</span>`;
      return at != null ? link("Seen") : html`<span>Not shown in the video</span>`;
    default:
      return "";
  }
}

// Changed for the cook's requests: say why, and what it was.
function adaptedNote(ing, video) {
  const why = ing.adapted?.request;
  const origin = video.platform === "instagram_caption" ? "caption" : "video";
  if (ing.adapted?.kind === "added") return html`<span class="badge badge-adapted">Added for you</span> <span>${why}</span>`;
  if (ing.adapted?.kind === "replaced") {
    return html`<span class="badge badge-adapted">Swapped for you</span> <span>instead of ${ing.original?.name} (${why})</span>`;
  }
  const was = formatAmount(ing.original?.quantity, ing.original?.unit);
  return html`<span class="badge badge-adapted">Changed for you</span> <span>${why}${was ? `; ${was} in the ${origin}` : ""}</span>`;
}

// ---------- Notes ----------

function notesSection(recipe, video) {
  if (!recipe.tips.length && !recipe.video_notes.length) return "";
  return html`
    <section aria-labelledby="notes-h">
      <h2 id="notes-h">From the video</h2>
      <ul class="notes">
        ${recipe.tips.map((t) => html`<li>${tidyText(t)}</li>`)}
        ${recipe.video_notes.map(
          (n) => html`<li>${tidyText(n.note)}${n.at_s != null
            ? html` <a href="${watchUrl(video.id, n.at_s)}" target="_blank" rel="noopener">${formatClock(n.at_s)}</a>`
            : ""}</li>`,
        )}
      </ul>
    </section>
  `;
}

// ---------- Helpers ----------

function languageNote(recipe, fromCaption) {
  if (fromCaption) return recipe.language ? `${recipe.language} caption` : null;
  if (!recipe.has_narration || recipe.language === "none") return "No narration";
  return recipe.language ? `${recipe.language} narration` : null;
}

const watchUrl = (id, seconds) =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(id)}${seconds != null ? `&t=${Math.floor(seconds)}s` : ""}`;

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
