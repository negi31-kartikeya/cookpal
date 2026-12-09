// Cook mode: one step at a time, readable from arm's length.
//   - the instruction, what goes in (scaled), and how to tell it's done
//   - a tap-to-start timer when the video gives a duration (keeps running across steps)
//   - the step's clip from the video, loaded only when you ask for it
//   - "meanwhile" hints for steps that can run in parallel
//   - the screen stays on while you're in cook mode

import { html, mount, $, formatClock } from "../lib/dom.js";
import { session } from "../lib/store.js";
import { keepScreenOn, releaseScreen } from "../lib/wakelock.js";
import { servingsFactor, scaleQuantity, factorFor, formatAmount } from "../lib/scale.js";
import * as timers from "../lib/timers.js";
import { loadEntry } from "./recipe.js";
import { stepText, useAmount } from "../lib/stepText.js";
import { tidyText } from "../lib/text.js";
import { currentRecipe, ensureAdaptation } from "../lib/adapt.js";

const CLIP_LEAD_IN_S = 2; // start a little early; timestamps are approximate

// An amount written in the instruction ("2.5 cups of water"), as opposed to a time
// ("1.5 to 2 minutes"). Only amounts go stale when the recipe is scaled.
const AMOUNT_IN_TEXT = /\d+(\.\d+)?\s*(cups?|tsp|tbsp|teaspoons?|tablespoons?|g|grams?|kg|ml|l|litres?|liters?|katoris?|glass(es)?|pieces?|inch(es)?)\b/i;

export async function render(root, ctx, videoId, stepNumber) {
  const entry = await loadEntry(root, ctx, videoId);
  if (!entry) return;
  await ensureAdaptation(ctx, videoId); // instant when the prep screen already fetched it
  const { video } = entry;
  const { recipe } = currentRecipe(ctx, videoId, entry);
  const total = recipe.steps.length;

  if (stepNumber < 1) return ctx.go(`#/r/${videoId}/cook/1`);
  if (total === 0) return ctx.go(`#/r/${videoId}`); // e.g. a caption with ingredients only
  if (stepNumber > total) return finish(root, ctx, entry);

  const step = recipe.steps[stepNumber - 1];
  const next = recipe.steps[stepNumber] ?? null;
  const prefs = ctx.prefsFor(videoId) ?? {};
  const { base, target, factor } = servingsFactor(recipe, prefs);

  session.set(`step:${videoId}`, stepNumber);
  timers.useRecipe(videoId);
  keepScreenOn();

  mount(
    root,
    html`
      <main class="screen cook">
        <div class="cook-top">
          <a class="back" href="#/r/${videoId}">Ingredients</a>
          <span class="step-count">Step ${step.n} of ${total}</span>
          <a class="ask-link" href="#/r/${videoId}/ask">Ask or fix</a>
        </div>
        <div class="progress" role="progressbar" aria-label="Recipe progress" aria-valuemin="1" aria-valuemax="${total}"
          aria-valuenow="${step.n}"><span style="width: ${(step.n / total) * 100}%"></span></div>

        <article class="step" aria-live="polite">
          ${step.source === "ai_estimate" ? html`<p class="badge badge-estimate">Estimated step</p>` : ""}
          ${step.adapted
            ? html`<p class="adapted-step"><span class="badge badge-adapted">Changed for you: ${step.adapted.request}</span> Not tested: taste as you go.</p>`
            : ""}
          <h1 class="instruction ${stepText(step, recipe).length > 100 ? "is-long" : ""}">${stepText(step, recipe)}</h1>

          ${step.uses.length ? usesList(step, recipe, factor, target) : ""}
          ${factor !== 1 && step.uses.length && AMOUNT_IN_TEXT.test(stepText(step, recipe))
            ? html`<p class="numbers-note">Numbers in the sentence above are from the video (for ${base}). Use the amounts in the list, scaled for ${target}.</p>`
            : ""}

          ${step.doneness_cue ? html`<p class="cue"><span class="cue-label">Done when:</span> ${tidyText(step.doneness_cue)}</p>` : ""}

          <div id="timer-slot"></div>

          ${parallelHints(step, recipe, videoId)}

          ${clipBlock(step, next, video)}
        </article>

        <div id="timer-tray" class="timer-tray"></div>

        <nav class="cook-nav" aria-label="Steps">
          ${step.n > 1
            ? html`<a class="secondary button" href="#/r/${videoId}/cook/${step.n - 1}">Back</a>`
            : html`<a class="secondary button" href="#/r/${videoId}">Ingredients</a>`}
          <a class="primary button" href="#/r/${videoId}/cook/${step.n + 1}">${step.n === total ? "Finish" : "Next step"}</a>
        </nav>
      </main>
    `,
  );

  // ---------- Timer for this step, and running timers from other steps ----------
  // Full redraw only when a timer changes state; ticks just update the numbers,
  // so buttons are never replaced under a finger mid-tap.
  const drawTimers = () => {
    mount($("#timer-slot", root), step.timer_seconds ? timerControl(step) : "");
    mount($("#timer-tray", root), trayView(step.n, videoId));
  };
  const updateTimes = () => {
    root.querySelectorAll("[data-left]").forEach((el) => {
      el.textContent = formatClock(Math.ceil(timers.remainingMs(timers.get(Number(el.dataset.left))) / 1000));
    });
  };
  drawTimers();
  const unsubscribe = timers.subscribe((kind) => (kind === "tick" ? updateTimes() : drawTimers()));

  $("#timer-slot", root).addEventListener("click", (event) => {
    const action = event.target.closest("[data-timer]")?.dataset.timer;
    if (action === "start") timers.start(step.n, step.timer_seconds, step.instruction);
    if (action === "pause") timers.pause(step.n);
    if (action === "resume") timers.resume(step.n);
    if (action === "reset") timers.reset(step.n);
  });

  // ---------- Clip: load the player only when asked (saves data) ----------
  $("#clip", root)?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-clip]");
    if (!button) return;
    const frame = $(".clip-frame", root);
    mount(
      frame,
      html`<iframe src="${embedUrl(video.id, step, next)}" title="Video clip for step ${step.n}"
        allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`,
    );
    button.textContent = "Replay this step";
  });

  // ---------- Keyboard: arrows move between steps ----------
  const onKey = (event) => {
    if (event.target.closest("input, textarea")) return;
    if (event.key === "ArrowRight") ctx.go(`#/r/${videoId}/cook/${step.n + 1}`);
    if (event.key === "ArrowLeft" && step.n > 1) ctx.go(`#/r/${videoId}/cook/${step.n - 1}`);
  };
  document.addEventListener("keydown", onKey);

  ctx.cleanup = (nextHash) => {
    unsubscribe();
    document.removeEventListener("keydown", onKey);
    if (!nextHash.includes("/cook/")) releaseScreen(); // keep the screen on between steps
  };
}

// ---------- Pieces ----------

function usesList(step, recipe, factor, target) {
  const local = new Map(recipe.ingredients.map((i) => [i.name, i.local_name]));
  return html`
    <div class="uses">
      <p class="uses-label">${factor !== 1 ? `Add (for ${target})` : "Add"}</p>
      <ul>
        ${step.uses.map((use) => {
          const { quantity, unit } = useAmount(use, recipe); // older cached recipes may lack the step's amount
          const amount = formatAmount(scaleQuantity(quantity, factorFor(use.ingredient, factor)), unit, { round: factor !== 1 }) ?? null;
          const localName = local.get(use.ingredient);
          return html`<li>
            <span class="use-amount ${amount ? "" : "is-missing"}">${amount ?? "amount not stated"}</span>
            <span class="use-name">${use.ingredient}${localName && localName.toLowerCase() !== use.ingredient.toLowerCase()
              ? html` <span class="local-name">${localName}</span>`
              : ""}</span>
          </li>`;
        })}
      </ul>
    </div>
  `;
}

function timerControl(step) {
  const timer = timers.get(step.n);
  const full = formatClock(step.timer_seconds);
  if (!timer) {
    return html`<button type="button" class="timer-button" data-timer="start">Start ${full} timer</button>`;
  }
  if (timer.done) {
    return html`<div class="timer is-done">
      <span class="timer-time">Done</span>
      <button type="button" class="text-button" data-timer="start">Start again</button>
    </div>`;
  }
  const left = formatClock(Math.ceil(timers.remainingMs(timer) / 1000));
  return html`<div class="timer ${timer.endAt ? "is-running" : "is-paused"}">
    <span class="timer-time" role="timer" data-left="${step.n}">${left}</span>
    ${timer.endAt
      ? html`<button type="button" class="secondary button" data-timer="pause">Pause</button>`
      : html`<button type="button" class="secondary button" data-timer="resume">Resume</button>`}
    <button type="button" class="text-button" data-timer="reset">Reset</button>
  </div>`;
}

// Timers running for other steps, so you never lose track of the dal on the stove.
function trayView(currentStep, videoId) {
  const others = timers.all().filter((t) => t.step !== currentStep && !t.done);
  if (!others.length) return "";
  return html`${others.map(
    (t) => html`<a class="tray-item" href="#/r/${videoId}/cook/${t.step}">
      Step ${t.step}: <span data-left="${t.step}">${formatClock(Math.ceil(timers.remainingMs(t) / 1000))}</span> left${t.endAt ? "" : " (paused)"}
    </a>`,
  )}`;
}

function parallelHints(step, recipe, videoId) {
  const others = step.parallel_with.map((n) => recipe.steps[n - 1]).filter(Boolean);
  if (!others.length) return "";
  return html`<div class="meanwhile">
    <p class="meanwhile-label">Meanwhile you can do</p>
    ${others.map(
      (s) => html`<a href="#/r/${videoId}/cook/${s.n}">Step ${s.n}: ${stepText(s, recipe)}</a>`,
    )}
  </div>`;
}

function clipBlock(step, next, video) {
  // Recipes from an Instagram caption have no clips: CookPal never saw the video.
  if (video.platform === "instagram_caption") {
    return video.source_url
      ? html`<div class="clip"><a class="clip-link" href="${video.source_url}" target="_blank" rel="noopener">Open the reel on Instagram</a></div>`
      : "";
  }

  const youtubeLink = html`<a class="clip-link" href="${watchUrl(video.id, step.start_s)}" target="_blank" rel="noopener">${step.start_s != null
    ? `Open in YouTube at ${formatClock(step.start_s)}`
    : "Open the video on YouTube"}</a>`;

  // No timestamp, or the owner doesn't allow embedding: a link is all we can offer.
  // Changed or added for the cook's requests: the clip (if any) shows the original method.
  const changedNote = step.adapted
    ? html`<p class="clip-note">${step.start_s != null ? "This step was changed for you; the clip shows the original method." : "This step was added for you, so there's no clip."}</p>`
    : "";
  if (step.start_s == null && step.adapted) return html`<div class="clip">${changedNote}</div>`;
  if (step.start_s == null || video.embeddable === false) {
    return html`<div class="clip">${youtubeLink}</div>`;
  }
  const end = clipEnd(step, next);
  return html`<div class="clip" id="clip">
    ${changedNote}
    <div class="clip-frame"></div>
    <button type="button" class="secondary button" data-clip>
      Watch this step (${formatClock(step.start_s)}${end ? `–${formatClock(end)}` : ""})
    </button>
    ${youtubeLink}
  </div>`;
}

function clipEnd(step, next) {
  const end = step.end_s ?? next?.start_s ?? null;
  return end != null && end > step.start_s ? end : null;
}

function embedUrl(id, step, next) {
  const params = new URLSearchParams({
    start: String(Math.max(0, step.start_s - CLIP_LEAD_IN_S)),
    autoplay: "1",
    playsinline: "1",
    rel: "0",
  });
  const end = clipEnd(step, next);
  if (end) params.set("end", String(end + 1));
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?${params}`;
}

const watchUrl = (id, seconds) =>
  `https://www.youtube.com/watch?v=${encodeURIComponent(id)}${seconds != null ? `&t=${Math.floor(seconds)}s` : ""}`;

// ---------- Finish ----------

function finish(root, ctx, entry) {
  const { recipe, video } = entry;
  session.set(`step:${video.id}`, null);
  releaseScreen();
  mount(
    root,
    html`<main class="screen cook-done">
      <h1>${recipe.dish} is ready.</h1>
      <p class="lede">That was the last step. Taste once more and adjust salt before serving.</p>
      <div class="actions">
        <a class="secondary button" href="#/r/${video.id}/cook/${recipe.steps.length}">Back to the last step</a>
        <a class="primary button" href="#/">Cook something else</a>
      </div>
    </main>`,
  );
}
