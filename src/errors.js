// Every failure the user can see has a stable code (the frontend switches on it),
// an HTTP status, a plain-language message, and optionally a suggested action.

export class AppError extends Error {
  constructor(code, message, { status = 400, action = null, details = null } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.action = action; // e.g. "paste_caption", "try_another"
    this.details = details; // safe, user-visible extras (never secrets)
  }

  toJSON() {
    return { code: this.code, message: this.message, action: this.action, details: this.details };
  }
}

export const errors = {
  invalidUrl: () =>
    new AppError("invalid_url", "That doesn't look like a link. Paste a YouTube or Instagram video link.", {
      status: 400,
    }),

  unsupportedSite: () =>
    new AppError("unsupported_site", "CookPal works with YouTube and Instagram links for now.", { status: 400 }),

  instagramPasteCaption: () =>
    new AppError(
      "instagram_paste_caption",
      "We can't open Instagram reels directly yet. Paste the reel's caption and we'll build the recipe from it.",
      { status: 422, action: "paste_caption" },
    ),

  videoUnavailable: () =>
    new AppError("video_unavailable", "This video is private, deleted or not available. Try another link.", {
      status: 404,
      action: "try_another",
    }),

  liveStream: () =>
    new AppError("live_stream", "This is a live or upcoming stream. Try again once it has been published as a video.", {
      status: 422,
      action: "try_another",
    }),

  tooLong: (minutes, maxMinutes) =>
    new AppError(
      "too_long",
      `This video is ${minutes} min long. CookPal handles videos up to ${maxMinutes} min for now.`,
      { status: 422, action: "try_another", details: { minutes, max_minutes: maxMinutes } },
    ),

  notARecipe: (reason) =>
    new AppError("not_a_recipe", `This doesn't look like a recipe video${reason ? `: ${reason}` : "."}`, {
      status: 422,
      action: "try_another",
      details: { reason },
    }),

  upstream: (what) =>
    new AppError("upstream_error", `We couldn't ${what} right now. Please try again in a minute.`, { status: 502 }),

  badRequest: (message) => new AppError("bad_request", message, { status: 400 }),

  budgetExhausted: () =>
    new AppError(
      "budget_exhausted",
      "CookPal has reached today's limit for new videos. Recipes others have already opened still work; please try a new video tomorrow.",
      { status: 503 },
    ),

  visitorLimit: (limit) =>
    new AppError("visitor_limit", `You've opened ${limit} new videos today, which is the daily limit for this preview. Recipes you've already opened still work.`, {
      status: 429,
      details: { limit },
    }),

  notCached: () =>
    new AppError("not_cached", "We don't have this recipe yet. Paste the video link to create it.", { status: 404 }),
};
