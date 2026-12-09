// Ask / Recover: questions while cooking ("how much salt for 4?", "I added too
// much salt"). Every answer says where it came from: the video (or caption), or
// general cooking knowledge. The conversation is kept for this browser session.

import { html, mount, $, formatClock } from "../lib/dom.js";
import { session } from "../lib/store.js";
import { askChat } from "../lib/api.js";
import { servingsFactor } from "../lib/scale.js";
import { loadEntry } from "./recipe.js";
import { currentRecipe, chatChanges } from "../lib/adapt.js";

const MAX_SENT = 6;

export async function render(root, ctx, videoId) {
  const entry = await loadEntry(root, ctx, videoId);
  if (!entry) return;
  const { video } = entry;
  const { recipe } = currentRecipe(ctx, videoId, entry);
  const fromCaption = video.platform === "instagram_caption";
  const origin = fromCaption ? "caption" : "video";

  const step = session.get(`step:${videoId}`);
  const backHref = step ? `#/r/${videoId}/cook/${step}` : `#/r/${videoId}`;
  const { target } = servingsFactor(recipe, ctx.prefsFor(videoId));
  const thread = session.get(`chat:${videoId}`, []);
  let waiting = false;

  mount(
    root,
    html`
      <main class="screen ask">
        <a class="back" href="${backHref}">${step ? `Back to step ${step}` : "Ingredients"}</a>
        <h1 class="ask-title">Ask about ${recipe.dish}</h1>
        <p class="section-note">
          Answers use the recipe from the ${origin} first, and say so when they don't.
        </p>
        <ol class="thread" id="thread" aria-live="polite"></ol>
        <div id="suggestions"></div>
        <form class="ask-form" id="ask-form">
          <label class="visually-hidden" for="question">Your question</label>
          <textarea id="question" rows="1" maxlength="600" placeholder="Ask, or say what went wrong"></textarea>
          <button type="submit" class="primary">Ask</button>
        </form>
      </main>
    `,
  );

  const threadEl = $("#thread", root);
  const input = $("#question", root);

  const draw = () => {
    mount(
      threadEl,
      html`${thread.map((m) => (m.role === "user" ? userBubble(m) : m.error ? errorBubble(m) : answerBubble(m, video, videoId, origin)))}
        ${waiting ? html`<li class="bubble bubble-answer is-waiting">Thinking…</li>` : ""}`,
    );
    mount($("#suggestions", root), thread.length ? "" : suggestions(recipe, step, target));
    threadEl.lastElementChild?.scrollIntoView({ block: "nearest" });
  };

  const send = async (text) => {
    const question = text.trim();
    if (!question || waiting) return;
    if (thread.at(-1)?.error) thread.pop(); // drop the failed answer we're retrying
    if (thread.at(-1)?.role !== "user" || thread.at(-1).content !== question) thread.push({ role: "user", content: question });
    waiting = true;
    input.value = "";
    draw();

    try {
      const messages = thread.filter((m) => !m.error).slice(-MAX_SENT).map((m) => ({ role: m.role, content: m.content }));
      const reply = await askChat({
        id: videoId,
        messages,
        step: step ?? undefined,
        servings: target ?? undefined,
        ...chatChanges(ctx, videoId, entry), // talk about the adjusted recipe if that's what the cook sees
      });
      thread.push({ role: "assistant", content: reply.answer, source: reply.source, steps: reply.steps, at_s: reply.at_s });
    } catch (err) {
      thread.push({ role: "assistant", error: true, content: err.message ?? "Something went wrong.", retry: question });
    }
    waiting = false;
    session.set(`chat:${videoId}`, thread.filter((m) => !m.error));
    draw();
    input.focus();
  };

  $("#ask-form", root).addEventListener("submit", (event) => {
    event.preventDefault();
    send(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send(input.value);
    }
  });
  // On this screen's own element (recreated each visit), not on #app, so handlers don't pile up.
  $("main.ask", root).addEventListener("click", (event) => {
    const suggestion = event.target.closest("[data-ask]");
    if (suggestion) send(suggestion.dataset.ask);
    const retry = event.target.closest("[data-retry]");
    if (retry) send(retry.dataset.retry);
  });

  draw();
  if (!thread.length) input.focus({ preventScroll: true });
}

// ---------- Pieces ----------

const LABELS = {
  video: { video: "From the video", caption: "From the caption" },
  mixed: { video: "Partly from the video, partly general cooking knowledge", caption: "Partly from the caption, partly general cooking knowledge" },
  general: { video: "General cooking knowledge, not from the video", caption: "General cooking knowledge, not from the caption" },
};

function userBubble(m) {
  return html`<li class="bubble bubble-user">${m.content}</li>`;
}

function answerBubble(m, video, videoId, origin) {
  const label = LABELS[m.source]?.[origin] ?? LABELS.general[origin];
  return html`<li class="bubble bubble-answer">
    <p class="answer-source source-${m.source}">${label}</p>
    <p class="answer-text">${m.content}</p>
    ${m.steps?.length || m.at_s != null
      ? html`<p class="answer-refs">
          ${(m.steps ?? []).map((n) => html`<a href="#/r/${videoId}/cook/${n}">Step ${n}</a>`)}
          ${m.at_s != null
            ? html`<a href="https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}&t=${Math.floor(m.at_s)}s" target="_blank" rel="noopener">Watch at ${formatClock(m.at_s)}</a>`
            : ""}
        </p>`
      : ""}
  </li>`;
}

function errorBubble(m) {
  return html`<li class="bubble bubble-answer bubble-error">
    <p class="answer-text">${m.content}</p>
    <button type="button" class="text-button" data-retry="${m.retry}">Try again</button>
  </li>`;
}

function suggestions(recipe, step, target) {
  const ideas = [];
  const salt = recipe.ingredients.find((i) => /\b(salt|namak)\b/i.test(i.name));
  if (salt && target) ideas.push(`How much salt for ${target}?`);
  ideas.push("I added too much salt. How do I fix it?");
  const current = step ? recipe.steps[step - 1] : null;
  if (current?.doneness_cue) ideas.push(`How do I know step ${step} is done?`);
  const swap = recipe.ingredients.find((i) => /\b(ghee|cream|butter|paneer|curd|yogurt|dahi|besan|maida)\b/i.test(i.name));
  if (swap) ideas.push(`What can I use instead of ${swap.name}?`);
  ideas.push("It's sticking to the pan. What should I do?");
  return html`<div class="suggestions">
    <p class="uses-label">Try asking</p>
    ${ideas.slice(0, 4).map((q) => html`<button type="button" class="chip" data-ask="${q}">${q}</button>`)}
  </div>`;
}
