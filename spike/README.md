# Spike 1: YouTube URL → Gemini → recipe JSON

Throwaway test, not app code.

## What it checks

1. Can Gemini, called through OpenRouter, watch a YouTube video **from just its URL**? (Google fetches the video, so our server never downloads from YouTube and avoids YouTube's bot blocking.)
2. Is the output good enough to cook from: real quantities, steps with timestamps, timers, doneness cues, Hinglish understood, non-recipes rejected?
3. What does one video cost, and how long does it take?
4. Does the `static` or `agentic` video processing mode change quality or cost?

## Files

| File | What it is |
|---|---|
| `youtube-gemini.mjs` | The script. Node 20.6+, no dependencies. |
| `extraction-prompt.md` | The prompt sent to Gemini. Kept separate so changes to it show up clearly in commits. |
| `links.txt` | Test links, one per line. `#` starts a comment. |
| `results/` | One JSON per video per run (full response + parsed recipe), plus `summary.csv`. |

## Setup

- `OPENROUTER_API_KEY` must be in `.env` at the repo root.
- Check `.env` is ignored by git: `git check-ignore .env` should print `.env`. If it prints nothing, add `.env` to `.gitignore` before committing anything.
- The script never prints or saves the key. It prints only the remaining credit, not the key's label (which can contain part of the key).

## Run it (from the repo root)

```sh
# Links from spike/links.txt, default model (google/gemini-2.5-flash), Gemini's default processing
node --env-file=.env spike/youtube-gemini.mjs

# Specific links instead of links.txt
node --env-file=.env spike/youtube-gemini.mjs "https://www.youtube.com/watch?v=VIDEO_ID" "https://youtu.be/VIDEO_ID"

# Another model (flag or env var)
node --env-file=.env spike/youtube-gemini.mjs --model google/gemini-2.5-flash-lite
SPIKE_MODEL=google/gemini-2.5-pro node --env-file=.env spike/youtube-gemini.mjs

# Processing mode: static (fixed frame rate, one pass) or agentic (model navigates the timeline)
node --env-file=.env spike/youtube-gemini.mjs --processing static
node --env-file=.env spike/youtube-gemini.mjs --processing agentic
```

Suggested order: run all links once with the defaults, then once with `--processing static` and once with `--processing agentic`, and compare cost and quality in `summary.csv`. Each run is labelled with its model and processing mode.

## Reading the output

Each video prints one line while running, e.g.

```
✓ [1/4] abc123DEF45  Jeera rice · Hinglish · 9 ingr (2 missing/est) · 7 steps (7 timed) · 2 timers · 1 uncertain · 41.3s · $0.0102
```

`summary.csv` columns to scan first:

- `status`: `ok`, `error` (API, timeout, network) or `parse_error` (the model didn't return valid JSON).
- `cost_usd`, `latency_s`: cost and time per video.
- `n_ingredients_missing_or_estimated`: ingredients with source `missing` or `ai_estimate`. "To taste" items don't count.
- `n_steps_with_timestamps` vs `n_steps`: every step should have a start time.
- `n_timers`, `n_uncertain`: timers only where a duration was stated; uncertain items should be honest, not empty by default.
- `finish_reason`: `length` means the output was cut off.
- `prompt_version`: short hash of `extraction-prompt.md`. Compare runs with different versions to see whether a prompt change helped.

Automatic rule checks. These should all be 0; anything else is also flagged with ⚠ on the console line:

| Column | Prompt rule it checks |
|---|---|
| `n_duplicate_ingredients` | One line per ingredient, total across uses |
| `n_ingredients_without_evidence` | `audio` / `on_screen` / `visual` must come with a `first_seen` timestamp |
| `n_non_food_in_ingredients` | Charcoal, foil, skewers etc. go under equipment (keyword check, so not exhaustive) |
| `n_step_uses_unmatched` | Each step's `uses` names an ingredient from the list |

If the columns change between script versions, the old `summary.csv` is kept as `summary-before-<run>.csv` and a fresh one is started.

## Review by hand (per video, with the video open)

- [ ] **Quantities:** pick 4–5 ingredients and check them against the video. Any quantity marked `audio` or `on_screen` that wasn't actually said or shown is an invented quantity, which is the worst failure.
- [ ] **Missing is honest:** ingredients marked `missing` really aren't stated in the video.
- [ ] **Evidence:** jump to 2–3 ingredients' `first_seen`. Is the ingredient shown or mentioned there?
- [ ] **Merged totals:** for an ingredient used twice (salt, oil), the total equals the sum of the step `uses`, or is null with an `uncertain` line if a part wasn't stated.
- [ ] **Only this video:** nothing in the ingredients or steps that isn't in the video (e.g. kasuri methi added because butter chicken "usually" has it).
- [ ] **Timestamps:** jump to 2–3 step `start` times. Does the action happen there, within ~5 seconds?
- [ ] **Steps:** in the right order, one action each, nothing important skipped.
- [ ] **Timers:** each `timer_seconds` matches a duration actually said or shown; whistles appear as doneness cues, not timers.
- [ ] **Hinglish:** for the Hindi/Hinglish video, are spoken quantities and instructions translated correctly? Are local names (jeera, haldi) right?
- [ ] **Non-recipe:** rejected with `is_recipe: false` and a sensible reason.
- [ ] **Short:** works at all, and output is proportionate to a 30–60 s video.
- [ ] **Long video:** finished within the timeout; cost noted.

Write a one-line verdict per video (good / usable with fixes / wrong). That becomes the test-set table for the submission.

## Known limits

- Google models are pinned to the Google AI Studio provider with no fallback, because only that provider accepts YouTube links. If AI Studio is down, the request fails instead of silently going elsewhere.
- Shorts and `youtu.be` links are converted to `https://www.youtube.com/watch?v=ID` before sending.
- Private, age-restricted or region-blocked videos are expected to fail; note the error message.
- If a model ID stops working, pick another from OpenRouter's models page filtered by video input.
