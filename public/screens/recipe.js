// Recipe screen. Step 4 placeholder: confirms the hand-off works and shows a
// summary. The full prep screen replaces this in step 5.

import { html, mount } from "../lib/dom.js";
import { getRecipe } from "../lib/api.js";

export async function render(root, ctx, videoId) {
  let entry = ctx.recipes.get(videoId);
  if (!entry) {
    mount(root, html`<main class="screen"><p class="muted">Loading recipe…</p></main>`);
    try {
      entry = await getRecipe(videoId);
      ctx.recipes.set(videoId, entry);
    } catch (err) {
      mount(
        root,
        html`<main class="screen">
          <section class="problem" role="alert"><h1>Recipe not found</h1><p>${err.message}</p></section>
          <div class="actions"><a class="primary button" href="#/">Paste a link</a></div>
        </main>`,
      );
      return;
    }
  }

  const { recipe, video } = entry;
  const prefs = ctx.prefsFor(videoId);
  mount(
    root,
    html`
      <main class="screen">
        <a class="back" href="#/">New recipe</a>
        <h1 class="dish">${recipe.dish}</h1>
        <p class="muted">From ${video.title}</p>
        <p>${recipe.ingredients.length} ingredients and ${recipe.steps.length} steps.
          ${prefs ? html`Cooking for ${prefs.servings}.` : ""}</p>
        <p class="muted">The full prep and cook screens arrive in the next update.</p>
      </main>
    `,
  );
}
