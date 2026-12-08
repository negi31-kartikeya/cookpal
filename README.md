# CookPal

Paste a YouTube or Instagram recipe video link and get a recipe you can cook from: ingredients up front, one step at a time, timers, and the matching clip of the video for each step.

**Early preview (POC), built for Indian home cooks.**

Live: https://cookpal.negi31-kartikeya.workers.dev/

## How it works

- One Cloudflare Worker serves the frontend (plain HTML/CSS/JS in `public/`, no build step) and the API (`/api/*`, in `src/`).
- The Worker sends the YouTube link to Gemini through OpenRouter; Google fetches the video, so the server never downloads it.
- Extracted recipes are cached in Workers KV by video ID, so a repeated link costs nothing.
- The browser never calls OpenRouter. API keys exist only as Worker secrets.

## Run locally

Needs Node 20+.

```sh
npm install
cp .dev.vars.example .dev.vars   # then put real keys in .dev.vars (git-ignored)
npm run dev                      # http://localhost:8787
```

## Deploy

```sh
npx wrangler login               # once
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put YOUTUBE_API_KEY
npm run deploy
```

Check: `https://<your-worker>.workers.dev/api/health` shows `"ok": true` and which secrets are set (never their values).

## Settings

Plain settings live in `wrangler.jsonc` under `vars` (change, then `npm run deploy`):

| Setting | Default | What it does |
|---|---|---|
| `MAX_VIDEO_MINUTES` | 30 | Longer videos are rejected before any AI call |
| `CHEAP_MODEL` | google/gemini-3.1-flash-lite | Pre-check, personalisation, chat (text only) |
| `EXTRACT_MODEL` | google/gemini-3.8-flash | Watches the YouTube video and extracts the recipe |

## API

| Route | What it does |
|---|---|
| `GET /api/health` | Up check; shows which secrets are set (never their values) |
| `POST /api/precheck` `{"url": "..."}` | Free/cheap checks before extraction: link type, private/deleted, live, length, and a text-only "is this a recipe?" check on the title and description. Rejects only clear non-recipes. Instagram links return `instagram_paste_caption`. |

Errors always look like `{"ok": false, "error": {"code", "message", "action", "details"}}`; `message` is written for the user.

## Tests

```sh
npm test    # unit tests with a fake network: no real API calls, no keys needed
```

## Known limits (POC)

- **Closing the tab during extraction may still cost money.** Extraction takes about 40–70 seconds. If the page is closed mid-way, the server may stop the work, but the AI call may already be paid for and the result isn't saved. Reopening the link starts over.
- Instagram links are not fetched yet: you paste the reel's caption instead.
- Output can vary slightly between runs of the same video. The first result is cached, so a given link gives a stable recipe.

## Project layout

```
src/index.js        API router
src/precheck.js     checks before extraction
src/youtube.js      link parsing, YouTube metadata (Data API, oEmbed fallback)
src/openrouter.js   the only code that calls OpenRouter; returns cost per call
src/errors.js       user-facing error codes and messages
src/prompts/        prompts as JS modules
test/               unit tests (node --test)
public/             frontend (index.html, styles.css, app.js)
spike/              throwaway feasibility tests (spike 1: YouTube → Gemini)
wrangler.jsonc      Worker config (no secrets)
```
