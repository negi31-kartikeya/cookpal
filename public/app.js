// CookPal frontend: a tiny hash router and shared state.
//   #/            home: paste a link, servings, changes
//   #/making      progress while the recipe is made (or an error)
//   #/r/<videoId>          prep: ingredients, servings, checklist
//   #/r/<videoId>/cook/<n> cook mode, step n
//   #/r/<videoId>/ask      Ask / Recover chat
//
// Dev: /?fixture=dal-tadka opens a saved recipe without spending anything.

import * as home from "./screens/home.js";
import * as making from "./screens/making.js";
import * as recipe from "./screens/recipe.js";
import * as cook from "./screens/cook.js";
import * as ask from "./screens/ask.js";
import { getFixture } from "./lib/api.js";
import { session } from "./lib/store.js";

const root = document.getElementById("app");

// Shared across screens for this page load.
export const ctx = {
  recipes: new Map(), // videoId → { video, recipe, extraction }
  job: null, // the recipe being made right now (see screens/making.js)
  cleanup: null, // set by a screen that needs to tidy up when you leave it; gets the next hash
  go(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  },
  prefsFor(videoId) {
    return session.get(`prefs:${videoId}`);
  },
  savePrefs(videoId, prefs) {
    session.set(`prefs:${videoId}`, prefs);
  },
};

// A YouTube video id, or "cap-…" for a recipe made from a pasted Instagram caption.
const RECIPE_ID = "[A-Za-z0-9_-]{11}|cap-[0-9a-f]{12}";

const routes = [
  [/^#?\/?$/, () => home.render(root, ctx)],
  [/^#\/making$/, () => making.render(root, ctx)],
  [new RegExp(`^#/r/(${RECIPE_ID})$`), (m) => recipe.render(root, ctx, m[1])],
  [new RegExp(`^#/r/(${RECIPE_ID})/cook/(\\d+)$`), (m) => cook.render(root, ctx, m[1], Number(m[2]))],
  [new RegExp(`^#/r/(${RECIPE_ID})/ask$`), (m) => ask.render(root, ctx, m[1])],
];

function route() {
  const hash = location.hash || "#/";
  const leaving = ctx.cleanup;
  ctx.cleanup = null;
  leaving?.(hash);
  for (const [pattern, show] of routes) {
    const match = pattern.exec(hash);
    if (match) {
      window.scrollTo(0, 0);
      show(match);
      return;
    }
  }
  ctx.go("#/");
}

async function start() {
  const fixture = new URLSearchParams(location.search).get("fixture");
  if (fixture) {
    try {
      const entry = await getFixture(fixture);
      ctx.recipes.set(entry.video.id, entry);
      // Keep ?fixture= in the URL so a reload loads the fixture again.
      if (!location.hash.startsWith(`#/r/${entry.video.id}`)) history.replaceState(null, "", `/?fixture=${fixture}#/r/${entry.video.id}`);
    } catch (err) {
      console.warn(err.message);
    }
  }
  window.addEventListener("hashchange", route);
  route();
}

start();
