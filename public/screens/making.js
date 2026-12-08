// Progress while the recipe is made, then hand-off to the recipe screen, or an
// error with a clear next step. The job lives in ctx, not in this screen, so going
// back to home doesn't cancel it (cancelling could waste a paid extraction).

import { html, mount, $, formatClock } from "../lib/dom.js";
import { streamRecipe } from "../lib/api.js";
import { keepScreenOn, releaseScreen } from "../lib/wakelock.js";

const ERROR_TITLES = {
  not_a_recipe: "That's not a recipe video",
  too_long: "That video is too long",
  video_unavailable: "We can't open that video",
  live_stream: "That's a live stream",
  instagram_paste_caption: "Instagram reels need one more step",
  budget_exhausted: "Today's limit is reached",
  visitor_limit: "You've reached today's limit",
  invalid_url: "That link doesn't work",
  unsupported_site: "That site isn't supported yet",
  upstream_error: "We couldn't read the video",
  network: "Connection lost",
};

export function startJob(ctx, url, prefs) {
  const job = {
    url,
    prefs,
    stage: "checking", // checking → watching → done | error
    video: null,
    likelyDish: null,
    watchingSince: null,
    error: null,
    done: false,
    title: null,
  };
  ctx.job = job;
  keepScreenOn();

  streamRecipe(url, (event) => {
    if (ctx.job !== job) return; // a newer job replaced this one
    if (event.type === "video") {
      job.video = event.video;
      job.likelyDish = event.likely_dish;
      job.title = event.likely_dish ?? event.video?.title;
    } else if (event.type === "status" && event.stage === "watching") {
      job.stage = "watching";
      job.watchingSince = Date.now();
    } else if (event.type === "recipe") {
      job.done = true;
      job.stage = "done";
      ctx.recipes.set(event.video.id, event);
      ctx.savePrefs(event.video.id, prefs);
      ctx.draft = null;
      releaseScreen();
      if (location.hash === "#/making") ctx.go(`#/r/${event.video.id}`);
      return;
    } else if (event.type === "error") {
      job.done = true;
      job.stage = "error";
      job.error = event.error;
      releaseScreen();
    }
    job.onChange?.();
  });

  ctx.go("#/making");
}

export function render(root, ctx) {
  const job = ctx.job;
  if (!job) return ctx.go("#/");
  if (job.stage === "done") return ctx.go(`#/r/${job.video?.id ?? ""}`);

  const draw = () => mount(root, job.stage === "error" ? errorView(job) : progressView(job));
  draw();
  wireActions(root, ctx, job);

  // Redraw on stream events; tick the elapsed clock once a second without a full redraw.
  job.onChange = () => {
    if (location.hash !== "#/making") return;
    draw();
    wireActions(root, ctx, job);
  };
  const timer = setInterval(() => {
    if (location.hash !== "#/making" || job.done) return clearInterval(timer);
    const clock = $("#elapsed", root);
    if (clock && job.watchingSince) clock.textContent = formatClock((Date.now() - job.watchingSince) / 1000);
  }, 1000);
}

function progressView(job) {
  const stages = [
    ["checking", "Checking the link"],
    ["watching", "Watching the video and writing your recipe"],
  ];
  const order = stages.map(([key]) => key);
  const current = order.indexOf(job.stage);

  return html`
    <main class="screen making">
      <a class="back" href="#/">Back</a>
      <h1 class="making-title">Making your recipe</h1>

      ${job.video ? videoCard(job.video, job.likelyDish) : ""}

      <ol class="stages" aria-live="polite">
        ${stages.map(([key, label], i) => {
          const state = i < current ? "done" : i === current ? "active" : "pending";
          return html`<li class="stage stage-${state}">
            <span class="stage-mark" aria-hidden="true"></span>
            <span>${label}${state === "done" ? html`<span class="visually-hidden"> (done)</span>` : ""}</span>
          </li>`;
        })}
      </ol>

      ${job.stage === "watching"
        ? html`<p class="elapsed-wrap">
            <span class="elapsed" id="elapsed" aria-hidden="true">${formatClock((Date.now() - job.watchingSince) / 1000)}</span>
            <span class="elapsed-hint">Usually under a minute.</span>
          </p>`
        : ""}

      <p class="keep-open">Keep this page open until your recipe appears. If you close it, the video has to be read again.</p>
    </main>
  `;
}

// Red only when something broke; a neutral notice when it's a limit or a next step.
const FAILURES = ["network", "upstream_error", "internal"];

function errorView(job) {
  const err = job.error ?? {};
  const failed = FAILURES.includes(err.code) || !ERROR_TITLES[err.code];
  const retryable = failed || err.action === "retry";
  return html`
    <main class="screen making">
      <a class="back" href="#/">Back</a>
      ${job.video ? videoCard(job.video, null) : ""}
      <section class="problem ${failed ? "problem-failed" : "problem-notice"}" role="alert">
        <h1>${ERROR_TITLES[err.code] ?? "Something went wrong"}</h1>
        <p>${errorBody(err)}</p>
      </section>
      <div class="actions">
        ${retryable ? html`<button type="button" class="primary" data-action="retry">Try again</button>` : ""}
        <button type="button" class="${retryable ? "secondary" : "primary"}" data-action="another">Try another link</button>
      </div>
    </main>
  `;
}

function errorBody(err) {
  // The title already says "not a recipe"; the model's reason is the useful part.
  if (err.code === "not_a_recipe" && err.details?.reason) return err.details.reason;
  // TODO(step 8): replace with the paste-caption form.
  if (err.code === "instagram_paste_caption") {
    return "We can't open Instagram reels directly yet. Pasting the reel's caption instead arrives in the next update; for now, try a YouTube link.";
  }
  return err.message ?? "Please try again.";
}

function videoCard(video, likelyDish) {
  return html`
    <figure class="video-card">
      ${video.thumbnail ? html`<img src="${video.thumbnail}" alt="" width="120" height="90" loading="lazy" />` : ""}
      <figcaption>
        <span class="video-title">${video.title}</span>
        <span class="video-meta">${video.channel}</span>
        ${video.duration_seconds != null ? html`<span class="video-meta">${formatClock(video.duration_seconds)} video</span>` : ""}
        ${likelyDish ? html`<span class="video-dish">Looks like ${likelyDish}</span>` : ""}
      </figcaption>
    </figure>
  `;
}

function wireActions(root, ctx, job) {
  root.querySelector('[data-action="retry"]')?.addEventListener("click", () => startJob(ctx, job.url, job.prefs));
  root.querySelector('[data-action="another"]')?.addEventListener("click", () => {
    ctx.draft = { ...job.prefs, url: "" };
    ctx.job = null;
    ctx.go("#/");
  });
}
