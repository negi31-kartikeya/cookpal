// CookPal Worker: serves the API under /api/*. Everything else is a static
// file from public/ (see "assets" in wrangler.jsonc).

import { json, errorResponse, readJsonBody } from "./http.js";
import { errors } from "./errors.js";
import { precheck, publicPrecheck } from "./precheck.js";
import { handleRecipeRequest, getCachedRecipe } from "./recipeStream.js";
import { checkBudget, recordSpend } from "./guard.js";
import { handleCaption } from "./caption.js";
import { handleChat } from "./chat.js";
import { handleAdapt } from "./adapt.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    try {
      if (pathname === "/api/health" && method === "GET") {
        return json({
          ok: true,
          service: "cookpal",
          // Only whether each secret/binding is set, never a value.
          secrets: { openrouter: Boolean(env.OPENROUTER_API_KEY), youtube: Boolean(env.YOUTUBE_API_KEY) },
          kv: Boolean(env.KV),
        });
      }

      // Main flow: streams progress, then the recipe (cached or freshly extracted).
      if (pathname === "/api/recipe" && method === "POST") {
        return handleRecipeRequest(request, env, ctx);
      }

      // Instagram: a recipe from a pasted caption. Nothing is fetched from Instagram.
      if (pathname === "/api/caption" && method === "POST") {
        return json(await handleCaption(request, env, await readJsonBody(request)));
      }

      // Personalisation: the cook's changes (Jain, No oven, less oil...) applied as checked edits.
      if (pathname === "/api/adapt" && method === "POST") {
        return json(await handleAdapt(request, env, await readJsonBody(request)));
      }

      // Ask / Recover chat about a cached recipe.
      if (pathname === "/api/chat" && method === "POST") {
        return json(await handleChat(request, env, await readJsonBody(request)));
      }

      // Cached recipe only, for page reloads. Never spends money.
      const cachedMatch = pathname.match(/^\/api\/recipe\/([^/]+)$/);
      if (cachedMatch && method === "GET") {
        return json(await getCachedRecipe(env, cachedMatch[1]));
      }

      // Pre-check on its own (debugging / manual checks).
      if (pathname === "/api/precheck" && method === "POST") {
        const body = await readJsonBody(request);
        if (typeof body?.url !== "string") throw errors.badRequest('Send {"url": "<video link>"}.');
        await checkBudget(env);
        try {
          const result = await precheck(env, body.url);
          await recordSpend(env, result.classification.costUsd);
          return json(publicPrecheck(result));
        } catch (err) {
          await recordSpend(env, err.costUsd);
          throw err;
        }
      }

      if (pathname.startsWith("/api/")) {
        return json({ ok: false, error: { code: "not_found", message: "Unknown API route." } }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      if (!err.code) {
        console.error(JSON.stringify({ event: "unhandled_error", path: pathname, message: err.message }));
      }
      return errorResponse(err);
    }
  },
};
