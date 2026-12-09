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
cp .dev.vars.example .dev.vars   # uncomment the lines and fill in real keys (git-ignored)
npm run dev                      # http://localhost:8787
```

To work on the screens without spending anything, open http://localhost:8787/?fixture=dal-tadka. It loads a saved recipe from `public/fixtures/`.

## Deploy

```sh
npx wrangler login               # once
npx wrangler kv namespace create cookpal-kv   # once; paste the id into wrangler.jsonc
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
| `DAILY_SPEND_CAP_USD` | 2 | App-wide AI spend per UTC day; after that only cached recipes work |
| `VISITOR_DAILY_LIMIT` | 10 | New (uncached) videos per visitor per UTC day |
| `EXTRACT_PROCESSING` | "" | Gemini video mode: `static`, `agentic`, or empty for Gemini's default |
| `CHEAP_MODEL` | google/gemini-3.1-flash-lite | Pre-check, personalisation, chat (text only) |
| `EXTRACT_MODEL` | google/gemini-3.8-flash | Watches the YouTube video and extracts the recipe |

### Changing the limits without a deploy

The spend cap and visitor limit are read from KV first, so they can be changed live:

```sh
npx wrangler kv key put --binding=KV --remote "config:daily_spend_cap_usd" "5"
npx wrangler kv key put --binding=KV --remote "config:visitor_daily_limit" "20"
npx wrangler kv key put --binding=KV --remote "config:visitor_daily_chats" "80"
npx wrangler kv key get --binding=KV --remote "spend:$(date -u +%F)"   # today's spend so far
```

Delete a `config:` key to fall back to the value in `wrangler.jsonc`. Changes can take up to a minute to reach every Cloudflare location.

## API

| Route | What it does |
|---|---|
| `GET /api/health` | Up check; shows which secrets are set (never their values) |
| `POST /api/recipe` `{"url": "..."}` | Main flow. Streams newline-delimited JSON events: `status`, `video` (after the pre-check), `heartbeat` (every 5 s), then `recipe` or `error`. Cached videos return immediately and cost nothing. |
| `POST /api/caption` `{"caption": "...", "url": "<optional reel link>"}` | Instagram: a text-only recipe from the reel's pasted caption. Returns the recipe, or `caption_no_recipe` when the caption doesn't contain one. |
| `POST /api/adapt` `{"id", "changes": [...]}` | Personalisation (Less spicy, No onion-garlic, Jain) as checked edits to the cached recipe, with a status per request (`applied`, `not_needed`, `impossible`, `failed`) and warnings. |
| `POST /api/chat` `{"id", "messages", "step", "servings", "changes"}` | Ask / Recover: a short answer about the cached recipe, with `source` = `video`, `mixed` or `general` and the steps/timestamp it used. |
| `GET /api/recipe/<videoId>` | The cached recipe, for page reloads. Never triggers an extraction. |
| `POST /api/precheck` `{"url": "..."}` | Free/cheap checks before extraction: link type, private/deleted, live, length, and a text-only "is this a recipe?" check on the title and description. Rejects only clear non-recipes. Instagram links return `instagram_paste_caption`. |

Errors always look like `{"ok": false, "error": {"code", "message", "action", "details"}}`; `message` is written for the user.

## Tests

```sh
npm test    # unit tests with a fake network: no real API calls, no keys needed
```

## How servings scaling works

Scaling runs in the browser (`public/lib/scale.js`): it's arithmetic, so it's instant and free, and the prep screen updates as you tap.

- Amounts are rounded to what you can measure: spoons to ¼, cups and katoris to ⅓ or ¼, grams to 5 or 10, pieces to ½.
- Salt, chilli, hing and garam masala, oil and ghee, and raising agents get a scaling tip, labelled as a tip rather than as coming from the video.
- Whole spices (bay leaf, cloves, cardamom, cinnamon) stay at the video's amount.
- If the video doesn't say how many it serves, amounts stay exactly as in the video.

## Instagram: paste the caption

Instagram's terms don't allow automated access, and Meta's APIs are the only permitted programmatic route. So **CookPal never fetches anything from Instagram**: no page, no video, no caption.

- Paste an Instagram link and the home screen explains why it can't be opened and asks for the reel's caption instead, with short steps for copying it (the Instagram app has no copy button for captions).
- The caption is turned into a recipe with a cheap text-only model. Everything is labelled **"from the caption"**: no clips, no timestamps, nothing estimated, and nothing added because the dish "usually" has it.
- If the caption has ingredients but no method, you get the prep list and a note that there's nothing to cook step by step.
- If the caption has no recipe ("comment RECIPE and I'll DM you", "recipe in bio"), CookPal says so instead of guessing.
- The reel link is optional and only used to link back to the reel. Same caption → same recipe from the cache, at no cost.

## Cook mode

- One step per screen: the instruction, what goes in (scaled), "Done when", and a timer if the video gives a duration. Arrow keys work on a laptop.
- Timers keep running when you move to other steps; running ones show above the step buttons. When one finishes it beeps, vibrates and shows a notice on any screen, and **Stop** takes you back to that step. Timers are computed from end times, so a throttled background tab doesn't make them drift.
- Each step's clip loads only when you tap **Watch this step** (saves data) and starts 2 s early because timestamps are approximate. If the owner blocks embedding, or a step has no timestamp, there's an "Open in YouTube at mm:ss" link instead (that link is always shown).
- The screen stays on in cook mode and while a recipe is being made.
- If the recipe is scaled and the instruction itself mentions an amount ("2.5 cups of water"), a note says to use the scaled list instead.

## Personalisation (changes)

Three changes, chosen on home or with "Adjust this recipe" on the prep screen: **Less spicy**, **No onion-garlic** and **Jain**. The extraction itself always stays faithful to the video.

**Why only these three.** Personalisation is the one place CookPal generates the recipe instead of reporting it, and there's no way to check that a change turns out well. So it's limited to changes whose outcome is predictable: adjusting amounts and leaving ingredients out. Method changes ("no oven", "pressure cooker") and free-text requests were built and then removed: an untested baking or pressure-cooking method can waste the ingredients and the evening. Those questions go to Ask, where the answer is labelled as general cooking knowledge.

- The model doesn't rewrite the recipe. It returns a short list of edits and, per request, a status and a summary of what changed and what the cook will notice in taste or texture. `src/adapt.js` applies the edits to a copy of the recipe and checks them: edits that name an ingredient or step that doesn't exist are dropped; a request whose edits all fail is shown as "Couldn't do", not as changed.
- Each request is reported as **Changed**, **Already fits**, **Can't do** (e.g. Jain for aloo paratha, whose filling is potato, with the usual alternative named) or **Couldn't do**.
- Every adjusted recipe says **"Not tested: taste as you go."** Changed items are labelled "Changed / Swapped / Added for you" with the request and the original amount. Steps that still mention a removed ingredient are flagged (mentions that belong to an ingredient still in the recipe, like "dry ginger powder", don't count).
- When Jain is asked for: "Jain practices vary between families and communities. Check these changes against what you follow."
- "Show the original" switches back at any time. Prep, cook mode and the chat all use the same version. Same recipe + same changes → cached, no cost. Servings scaling still runs in the browser, on top.

## Ask / Recover chat

"Ask or fix" in cook mode (and a link on the prep screen) opens a chat for questions and mistakes: "how much salt for 4?", "I added too much salt", "what can I use instead of ghee?".

- The server loads the cached recipe itself; the browser can't swap in a different one. The model sees the ingredients, steps, tips, video notes and uncertain items, the step you're on and how many you're cooking for, with amounts already scaled in code so it quotes numbers instead of doing arithmetic.
- Every answer is labelled **From the video** (or caption), **Partly from the video**, or **General cooking knowledge, not from the video**. The label is checked in code: an answer can only claim the video if it points to a real step, ingredient or timestamp in the recipe; otherwise it's shown as general knowledge. Answers that cite a step or moment link to it.
- Mistakes: video notes and tips are checked first, then one practical fix. Food-safety questions get the cautious answer.
- Cheap text model, 2–3 sentence answers in the language you type in. Daily per-visitor limit `visitor_daily_chats` (default 40), changeable live in KV like the other limits.

## Known limits (POC)

- **Closing the tab during extraction may still cost money.** Extraction takes about 40–70 seconds. If the page is closed mid-way, the server may stop the work, but the AI call may already be paid for and the result isn't saved. Reopening the link starts over.
- Instagram recipes are only as good as the caption: many reels keep the recipe in the video or in DMs.
- The spend cap and visitor limit are approximate: KV is eventually consistent, so two requests at the same moment can both pass. Days are UTC (they reset at 5:30 am IST).
- Timer sound needs a tap first (browser rule; starting a timer counts). On iPhone the silent switch can mute it; the vibration (Android) and on-screen notice still work. If the phone locks or the tab is in the background, the alarm sounds when you come back to the page.
- If two people submit the same new video at the same moment, both extractions run and are paid for; the second result overwrites the first in the cache.
- The model's output is checked in code where possible (see `src/recipe.js`): an ingredient said to come from the video without a timestamp is shown as an estimate, duplicates are merged, non-food items move to equipment, and placeholders the model sometimes leaks ("null" as an amount, "Add null cups of water") are repaired with the step's real amount or "(amount not stated)". The screens apply the same repair, so recipes cached before a fix are covered too. Each correction is listed under "uncertain".
- Output can vary slightly between runs of the same video. The first result is cached, so a given link gives a stable recipe.

## Project layout

```
src/index.js        API router
src/recipeStream.js POST /api/recipe: cache → budget → pre-check → visitor limit → extraction
src/extract.js      Gemini extraction + KV cache
src/adapt.js        POST /api/adapt: personalisation as checked edits
src/cache.js        loads a cached recipe (video or caption) by id
src/chat.js         POST /api/chat: grounded answers with a checked source label
src/caption.js      POST /api/caption: Instagram caption → text-only recipe (never fetches Instagram)
src/recipe.js       cleans and checks the model's recipe JSON
src/guard.js        daily spend cap, visitor limit, live settings
src/precheck.js     checks before extraction
src/youtube.js      link parsing, YouTube metadata (Data API, oEmbed fallback)
src/openrouter.js   the only code that calls OpenRouter; returns cost per call
src/errors.js       user-facing error codes and messages
src/prompts/        prompts as JS modules
test/               unit tests (node --test)
public/app.js       hash router: #/ home, #/making progress, #/r/<videoId> recipe
public/screens/     one module per screen
public/lib/adapt.js which version of the recipe to show (original or adjusted)
public/lib/         API client (reads the NDJSON stream), servings scaling, safe storage, wake lock, HTML escaping
public/fixtures/    saved recipes for working on the UI offline
spike/              throwaway feasibility tests (spike 1: YouTube → Gemini)
wrangler.jsonc      Worker config (no secrets)
```
