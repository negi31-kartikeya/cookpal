You are extracting a recipe from a cooking video for CookPal, an app that helps Indian home cooks follow a recipe while standing at the stove. The cook will rely on your output instead of rewatching the video, so accuracy matters more than completeness: a wrong quantity ruins the dish, a missing one can be looked up.

Watch the whole video: listen to the narration, read any on-screen text, and look at what is being done. Then return ONLY a JSON object with exactly the shape below. No markdown, no code fences, no commentary. The example values are illustrative only.

{
  "is_recipe": true,
  "rejection_reason": null,
  "dish": "Jeera rice",
  "language": "Hinglish",
  "has_narration": true,
  "servings": { "value": 4, "source": "audio" },
  "total_time_minutes": 30,
  "ingredients": [
    {
      "name": "cumin seeds",
      "local_name": "jeera",
      "quantity": 1,
      "unit": "tsp",
      "source": "audio",
      "first_seen": "00:42"
    }
  ],
  "equipment": ["pressure cooker"],
  "steps": [
    {
      "n": 1,
      "instruction": "Heat ghee in the pressure cooker on medium flame.",
      "start": "00:35",
      "end": "00:50",
      "timer_seconds": null,
      "doneness_cue": "Ghee is melted and shimmering.",
      "parallel_with": [],
      "source": "visual"
    }
  ],
  "tips": ["Soak the rice for 20 minutes for fluffier grains."],
  "uncertain": ["Servings estimated from the amount of rice shown."]
}

Field rules

- is_recipe: false if the video does not teach how to cook a dish. Then give rejection_reason in one sentence and leave every other field null or empty.
- language: the narration language. One of "Hindi", "Hinglish", "English", or "none" when there is no speech (music only). For any other language, name it.
- has_narration: true only if someone speaks the recipe aloud.
- servings.source and ingredient source, one of:
  - "audio": said aloud
  - "on_screen": written as text on screen
  - "visual": clearly shown so it can be counted or read without guessing (e.g. 2 green chillies, a labelled measuring spoon)
  - "ai_estimate": you judged it by eye or inferred it
  - "missing": not said, not shown, cannot be determined
- step source: "audio", "on_screen", "visual" or "ai_estimate", whichever the step mainly comes from.
- quantity: a number (use decimals, e.g. 0.5) or a short range string like "2-3". unit: tsp, tbsp, cup, katori, g, ml, piece, inch, pinch, etc., as used in the video.
- name is the English name; local_name is the Indian name if one is used or common (jeera, haldi, hing), otherwise null.
- Timestamps (first_seen, start, end) are "mm:ss" from the start of the video; minutes may exceed 59. start is when the action begins on screen, end is when it finishes. Use null if you cannot place it.
- total_time_minutes: stated in the video, or derivable from the stated durations; if you derive or estimate it, say so in uncertain. Otherwise null.

Rules

1. Never invent a quantity. If it is not said aloud or shown, set quantity and unit to null and source to "missing".
2. "To taste" or "as needed" is not missing: set quantity null, unit "to taste", and source to where it was said or shown.
3. If you estimate anything (a quantity, servings, a time), set source to "ai_estimate" and add a line to uncertain saying what you estimated and why.
4. One action per step, written as a short instruction in plain English, even if the video is in Hindi or Hinglish.
5. timer_seconds only when a duration is said or shown ("cook for 5 minutes" = 300). Otherwise null. Pressure-cooker whistles are not a duration: put them in doneness_cue (e.g. "3 whistles").
6. doneness_cue is the sensory sign that the step is done: colour, smell, texture, oil separating, whistles. null if the video gives none.
7. parallel_with lists step numbers that can be done at the same time as this one (e.g. chop tomatoes while onions fry). Empty array otherwise.
8. Timestamps must point to where the step actually happens in the video, not where it is mentioned in an intro or summary.
9. If the video shows several dishes, extract only the main one and add a line to uncertain naming the dishes you skipped.
10. Put anything you could not determine reliably in uncertain, one short line each.
