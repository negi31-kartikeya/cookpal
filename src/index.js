// CookPal Worker: serves the API under /api/*. Everything else is a static
// file from public/ (see "assets" in wrangler.jsonc).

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

      if (url.pathname.startsWith("/api/")) {
        return json({ error: { code: "not_found", message: "Unknown API route." } }, 404);
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(JSON.stringify({ event: "unhandled_error", path: url.pathname, message: err.message }));
      return json({ error: { code: "internal", message: "Something went wrong on our side. Please try again." } }, 500);
    }
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
