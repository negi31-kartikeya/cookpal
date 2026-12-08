// Cook mode. Step 5 placeholder so "Start cooking" lands somewhere sensible;
// the real one-step-at-a-time screen replaces this in step 6.

import { html, mount } from "../lib/dom.js";

export function render(root, ctx, videoId) {
  mount(
    root,
    html`<main class="screen">
      <a class="back" href="#/r/${videoId}">Ingredients</a>
      <h1 class="dish">Cook mode</h1>
      <p class="muted">One step at a time, with timers and the video clip for each step, arrives in the next update.</p>
    </main>`,
  );
}
