# CookPal

Paste a YouTube or Instagram recipe video link and get a recipe you can cook from: ingredients up front, one step at a time, timers, and the matching clip of the video for each step.

**Early preview (POC), built for Indian home cooks.**

Live: _add the workers.dev link after the first deploy_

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

## Known limits (POC)

- **Closing the tab during extraction may still cost money.** Extraction takes about 40–70 seconds. If the page is closed mid-way, the server may stop the work, but the AI call may already be paid for and the result isn't saved. Reopening the link starts over.
- Instagram links are not fetched yet: you paste the reel's caption instead.
- Output can vary slightly between runs of the same video. The first result is cached, so a given link gives a stable recipe.

## Project layout

```
src/index.js        API router
public/             frontend (index.html, styles.css, app.js)
spike/              throwaway feasibility tests (spike 1: YouTube → Gemini)
wrangler.jsonc      Worker config (no secrets)
```
