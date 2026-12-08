// CookPal Worker: serves the API under /api/*. Everything else is a static
// file from public/ (see "assets" in wrangler.jsonc).

import { json, errorResponse, readJsonBody } from "./http.js";
import { errors } from "./errors.js";
import { precheck, publicPrecheck } from "./precheck.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({
          ok: true,
          service: "cookpal",
          // Only whether each secret is set, never its value.
          secrets: {
            openrouter: Boolean(env.OPENROUTER_API_KEY),
            youtube: Boolean(env.YOUTUBE_API_KEY),
          },
        });
      }

      if (url.pathname === "/api/precheck" && request.method === "POST") {
        const body = await readJsonBody(request);
        if (typeof body?.url !== "string") throw errors.badRequest('Send {"url": "<video link>"}.');
        return json(publicPrecheck(await precheck(env, body.url)));
      }

      if (url.pathname.startsWith("/api/")) {
        return json({ ok: false, error: { code: "not_found", message: "Unknown API route." } }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      if (!err.code) {
        console.error(JSON.stringify({ event: "unhandled_error", path: url.pathname, message: err.message }));
      }
      return errorResponse(err);
    }
  },
};
