// Home: paste a link, say how many you're cooking for, pick any changes.
// Servings and changes are saved with the recipe and applied after extraction
// (the extraction itself always stays faithful to the video).

import { html, mount, $, $$ } from "../lib/dom.js";
import { local } from "../lib/store.js";
import { startJob, startCaptionJob } from "./making.js";

export const CHANGES = ["Less spicy", "No onion-garlic", "Jain", "No oven", "Pressure cooker"];
const MIN_SERVINGS = 1;
const MAX_SERVINGS = 20;

export function render(root, ctx) {
  const draft = { servings: local.get("servings", 4), changes: [], note: "", ...ctx.draft };

  mount(
    root,
    html`
      <main class="screen home">
        <header class="masthead">
          <p class="wordmark">CookPal</p>
          <h1>Cook from any recipe video.</h1>
          <p class="lede">
            Paste a YouTube or Instagram link. You get the ingredients first, then one step at a time with the
            matching moment from the video.
          </p>
          <p class="preview-note">Early preview, made for Indian home cooks.</p>
        </header>

        ${ctx.job && !ctx.job.done
          ? html`<a class="job-banner" href="#/making">Still making ${ctx.job.title ?? "your recipe"}. See progress</a>`
          : ""}

        <form id="make" class="make" novalidate>
          <label class="field-label" for="link">Video link</label>
          <div class="link-row">
            <input id="link" name="link" type="url" inputmode="url" autocomplete="off" autocapitalize="off"
              spellcheck="false" placeholder="https://youtu.be/…" value="${draft.url ?? ""}" required
              aria-describedby="link-error" />
            ${"clipboard" in navigator && "readText" in navigator.clipboard
              ? html`<button type="button" class="paste" id="paste">Paste</button>`
              : ""}
          </div>
          <p class="field-error" id="link-error" role="alert" hidden></p>

          <div class="caption-panel" id="caption-panel" ${isInstagram(draft.url) || draft.captionMode ? "" : "hidden"}>
            <p class="caption-why">
              Instagram doesn't allow apps to read reels automatically, so CookPal won't open this link. Paste the
              reel's caption instead and we'll make the recipe from what it says.
            </p>
            <details class="caption-how">
              <summary>How to copy a caption</summary>
              <ol>
                <li>In Instagram, tap Share on the reel, then Copy link.</li>
                <li>Open that link in Chrome or Safari, tap "more" under the reel, then press and hold to select the caption and copy it.</li>
              </ol>
              <p>Or take a screenshot of the caption and copy the text with Google Lens or Live Text.</p>
            </details>
            <label class="field-label" for="caption">Reel caption</label>
            <textarea id="caption" rows="6" maxlength="5000" placeholder="Paste the whole caption here"
              aria-describedby="caption-error caption-note">${draft.caption ?? ""}</textarea>
            <p class="field-error" id="caption-error" role="alert" hidden></p>
            <p class="caption-note" id="caption-note">Only what the caption says is used: no video clips, and nothing guessed.</p>
          </div>

          <div class="servings">
            <span class="field-label" id="servings-label">Cooking for how many?</span>
            <div class="stepper" role="group" aria-labelledby="servings-label">
              <button type="button" data-step="-1" aria-label="One person fewer">−</button>
              <output id="servings" aria-live="polite">${draft.servings}</output>
              <button type="button" data-step="1" aria-label="One person more">+</button>
            </div>
          </div>

          <fieldset class="changes">
            <legend class="field-label">Any changes? <span class="optional">(optional)</span></legend>
            <div class="chips">
              ${CHANGES.map(
                (c) => html`<button type="button" class="chip" aria-pressed="${String(draft.changes.includes(c))}">${c}</button>`,
              )}
            </div>
            <label class="visually-hidden" for="note">Anything else</label>
            <textarea id="note" rows="2" maxlength="200" placeholder="Anything else, e.g. less oil, no cream">${draft.note}</textarea>
          </fieldset>

          <button type="submit" class="primary">Make my recipe</button>
          <p class="fineprint">The first time takes about a minute. Videos up to 30 minutes.</p>
        </form>
      </main>
    `,
  );

  const form = $("#make", root);
  const link = $("#link", root);
  const linkError = $("#link-error", root);
  const servingsOut = $("#servings", root);
  let servings = draft.servings;

  $$(".stepper button", root).forEach((button) =>
    button.addEventListener("click", () => {
      servings = Math.min(MAX_SERVINGS, Math.max(MIN_SERVINGS, servings + Number(button.dataset.step)));
      servingsOut.textContent = servings;
    }),
  );

  $$(".chip", root).forEach((chip) =>
    chip.addEventListener("click", () => chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"))),
  );

  $("#paste", root)?.addEventListener("click", async () => {
    try {
      link.value = (await navigator.clipboard.readText()).trim();
      hideError();
      syncCaptionPanel();
    } catch {
      link.focus(); // permission denied: let them paste by hand
    }
  });

  const captionPanel = $("#caption-panel", root);
  const caption = $("#caption", root);
  const captionError = $("#caption-error", root);
  const syncCaptionPanel = () => {
    captionPanel.hidden = !(isInstagram(link.value) || (draft.captionMode && !link.value.trim()));
  };

  link.addEventListener("input", () => {
    hideError();
    syncCaptionPanel();
  });
  caption.addEventListener("input", () => {
    captionError.hidden = true;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = link.value.trim();
    const captionText = caption.value.trim();
    const useCaption = !captionPanel.hidden;
    const problem = useCaption ? null : checkLink(url);
    if (useCaption && captionText.length < 20) {
      captionError.textContent = captionText
        ? "That's too short to hold a recipe. Paste the whole caption, including the part under \"more\"."
        : "Paste the reel's caption first.";
      captionError.hidden = false;
      caption.focus();
      return;
    }
    if (problem) {
      linkError.textContent = problem;
      linkError.hidden = false;
      link.setAttribute("aria-invalid", "true");
      link.focus();
      return;
    }

    const prefs = {
      servings,
      changes: $$(".chip", root).filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.textContent),
      note: $("#note", root).value.trim(),
    };
    local.set("servings", servings); // remember the household size for next time
    ctx.draft = { ...prefs, url, caption: captionText, captionMode: useCaption };
    if (useCaption) startCaptionJob(ctx, { caption: captionText, url }, prefs);
    else startJob(ctx, url, prefs);
  });

  function hideError() {
    linkError.hidden = true;
    link.removeAttribute("aria-invalid");
  }

  if (draft.captionMode && draft.focusCaption) caption.focus();
  else if (!draft.url) link.focus({ preventScroll: true });
}

function isInstagram(url) {
  try {
    return /(^|\.)instagram\.com$/i.test(new URL(String(url ?? "").trim()).hostname);
  } catch {
    return false;
  }
}

// Quick check before sending; the server has the final say.
function checkLink(url) {
  if (!url) return "Paste a link to a recipe video first.";
  try {
    const { hostname, protocol } = new URL(url);
    if (!protocol.startsWith("http")) throw new Error();
    if (!/(^|\.)(youtube\.com|youtu\.be|instagram\.com)$/i.test(hostname)) {
      return "CookPal works with YouTube and Instagram links for now.";
    }
  } catch {
    return "That doesn't look like a link. Copy it from the YouTube or Instagram share button.";
  }
  return null;
}
