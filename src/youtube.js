// Link parsing and free YouTube metadata.
// Metadata comes from the YouTube Data API (needs YOUTUBE_API_KEY, 1 quota unit
// per lookup). If the key is missing or the API fails, we fall back to oEmbed,
// which needs no key but only gives the title and channel (no duration).

import { errors } from "./errors.js";

// ---------- Links ----------

// Returns { platform: "youtube", videoId, canonicalUrl } or { platform: "instagram", url }.
// Throws invalid_url / unsupported_site.
export function parseVideoLink(input) {
  let url;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    throw errors.invalidUrl();
  }
  if (!["http:", "https:"].includes(url.protocol)) throw errors.invalidUrl();

  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");

  if (host === "youtu.be" || host === "youtube.com") {
    const videoId = youtubeVideoId(url, host);
    if (!videoId) throw errors.invalidUrl();
    return { platform: "youtube", videoId, canonicalUrl: `https://www.youtube.com/watch?v=${videoId}` };
  }

  if (host === "instagram.com" && /^\/(reel|reels|p|tv)\/[^/]+/.test(url.pathname)) {
    return { platform: "instagram", url: `https://www.instagram.com${url.pathname}` };
  }

  throw errors.unsupportedSite();
}

function youtubeVideoId(url, host) {
  let id = null;
  if (host === "youtu.be") id = url.pathname.slice(1);
  else if (url.pathname === "/watch") id = url.searchParams.get("v");
  else id = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/)?.[1] ?? null;
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

// ---------- Metadata ----------

const DATA_API = "https://www.googleapis.com/youtube/v3/videos";
const METADATA_TIMEOUT_MS = 8_000;

// Returns a normalised metadata object, or throws video_unavailable / upstream_error.
export async function fetchYouTubeMetadata(env, videoId) {
  if (env.YOUTUBE_API_KEY) {
    try {
      return await fromDataApi(env.YOUTUBE_API_KEY, videoId);
    } catch (err) {
      if (err.code === "video_unavailable") throw err;
      console.error(JSON.stringify({ event: "youtube_data_api_failed", video_id: videoId, reason: err.message }));
      // fall through to oEmbed
    }
  }
  return fromOEmbed(videoId);
}

async function fromDataApi(apiKey, videoId) {
  const params = new URLSearchParams({ part: "snippet,contentDetails,status", id: videoId, key: apiKey });
  const res = await fetch(`${DATA_API}?${params}`, { signal: AbortSignal.timeout(METADATA_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Data API HTTP ${res.status}`); // message never includes the key

  const item = (await res.json()).items?.[0];
  // Private and deleted videos are not returned at all.
  if (!item) throw errors.videoUnavailable();
  if (item.status?.privacyStatus === "private") throw errors.videoUnavailable();

  const snippet = item.snippet ?? {};
  return {
    source: "youtube_data_api",
    videoId,
    title: snippet.title ?? "",
    channel: snippet.channelTitle ?? "",
    description: snippet.description ?? "",
    tags: Array.isArray(snippet.tags) ? snippet.tags.slice(0, 15) : [],
    language: snippet.defaultAudioLanguage ?? null,
    thumbnail: pickThumbnail(snippet.thumbnails),
    durationSeconds: parseIsoDuration(item.contentDetails?.duration),
    live: ["live", "upcoming"].includes(snippet.liveBroadcastContent),
    ageRestricted: item.contentDetails?.contentRating?.ytRating === "ytAgeRestricted",
    embeddable: item.status?.embeddable !== false,
  };
}

async function fromOEmbed(videoId) {
  const target = `https://www.youtube.com/watch?v=${videoId}`;
  let res;
  try {
    res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(target)}`, {
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
  } catch {
    throw errors.upstream("check this video");
  }
  // 404: no such video. 401/403: private (or embedding disabled; oEmbed can't tell these apart).
  if ([401, 403, 404].includes(res.status)) throw errors.videoUnavailable();
  if (!res.ok) throw errors.upstream("check this video");

  const data = await res.json();
  return {
    source: "oembed",
    videoId,
    title: data.title ?? "",
    channel: data.author_name ?? "",
    description: "",
    tags: [],
    language: null,
    thumbnail: data.thumbnail_url ?? null,
    durationSeconds: null, // unknown without the Data API
    live: false,
    ageRestricted: false,
    embeddable: true,
  };
}

function pickThumbnail(thumbnails) {
  if (!thumbnails) return null;
  return (thumbnails.high ?? thumbnails.medium ?? thumbnails.default ?? null)?.url ?? null;
}

// "PT15M51S" → 951, "PT1H2M3S" → 3723, "P0D" → 0. Returns null if unparseable.
export function parseIsoDuration(value) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value ?? ""));
  if (!m) return null;
  const [, d = 0, h = 0, min = 0, s = 0] = m.map((v) => (v === undefined ? 0 : Number(v)));
  return d * 86400 + h * 3600 + min * 60 + s;
}
