import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVideoLink, parseIsoDuration } from "../src/youtube.js";

test("parses the common YouTube link shapes to one canonical URL", () => {
  const id = "dQw4w9WgXcQ";
  for (const link of [
    `https://www.youtube.com/watch?v=${id}&t=30s`,
    `https://youtu.be/${id}?si=abc`,
    `https://youtube.com/shorts/${id}?feature=share`,
    `https://m.youtube.com/watch?v=${id}`,
    `  https://www.youtube.com/live/${id}  `,
  ]) {
    assert.deepEqual(parseVideoLink(link), {
      platform: "youtube",
      videoId: id,
      canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    });
  }
});

test("recognises Instagram reels and posts", () => {
  for (const link of [
    "https://www.instagram.com/reel/C1a2b3c4d5e/?igsh=xyz",
    "https://instagram.com/p/C1a2b3c4d5e/",
    "https://www.instagram.com/reels/C1a2b3c4d5e/",
  ]) {
    assert.equal(parseVideoLink(link).platform, "instagram");
  }
});

test("rejects things that are not video links", () => {
  assert.throws(() => parseVideoLink("not a url"), { code: "invalid_url" });
  assert.throws(() => parseVideoLink("ftp://youtube.com/watch?v=dQw4w9WgXcQ"), { code: "invalid_url" });
  assert.throws(() => parseVideoLink("https://www.youtube.com/@somechannel"), { code: "invalid_url" });
  assert.throws(() => parseVideoLink("https://www.instagram.com/somecook/"), { code: "unsupported_site" });
  assert.throws(() => parseVideoLink("https://vimeo.com/123"), { code: "unsupported_site" });
});

test("parses ISO 8601 durations from the Data API", () => {
  assert.equal(parseIsoDuration("PT15M51S"), 951);
  assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
  assert.equal(parseIsoDuration("PT45S"), 45);
  assert.equal(parseIsoDuration("P1DT2H"), 93600);
  assert.equal(parseIsoDuration("P0D"), 0);
  assert.equal(parseIsoDuration(undefined), null);
  assert.equal(parseIsoDuration("15:51"), null);
});
