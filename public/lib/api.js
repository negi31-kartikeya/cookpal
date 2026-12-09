// Talks to our own Worker only. The browser never calls OpenRouter.

const NETWORK_ERROR = {
  code: "network",
  message: "We lost the connection. Check your internet and try again.",
  action: "retry",
};

// POST /api/recipe and call onEvent for each streamed event
// (status, video, heartbeat, recipe, error). Resolves when the stream ends.
export async function streamRecipe(url, onEvent, signal) {
  let res;
  try {
    res = await fetch("/api/recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") return;
    onEvent({ type: "error", error: NETWORK_ERROR });
    return;
  }

  if (!res.ok || !res.body) {
    onEvent({ type: "error", error: (await res.json().catch(() => null))?.error ?? NETWORK_ERROR });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const handle = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === "recipe" || event.type === "error") finished = true;
    onEvent(event);
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      lines.forEach(handle);
    }
    handle(buffer);
  } catch (err) {
    if (err.name === "AbortError") return;
  }
  // Stream ended without a result: the connection dropped mid-way.
  if (!finished && !signal?.aborted) onEvent({ type: "error", error: NETWORK_ERROR });
}

// Instagram: a recipe from a pasted caption (nothing is fetched from Instagram).
// Resolves to { video, recipe, extraction } or throws an error object { code, message, action }.
export async function extractCaption(caption, url) {
  let res;
  try {
    res = await fetch("/api/caption", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caption, url }),
    });
  } catch {
    throw NETWORK_ERROR;
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw body?.error ?? NETWORK_ERROR;
  return body;
}

// Personalisation. Resolves to { requests, results, warnings, recipe }.
export async function adaptRecipe({ id, changes, note }) {
  let res;
  try {
    res = await fetch("/api/adapt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, changes, note }),
    });
  } catch {
    throw NETWORK_ERROR;
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw body?.error ?? NETWORK_ERROR;
  return body;
}

// Ask / Recover chat. Resolves to { answer, source, steps, ingredients, at_s }.
export async function askChat({ id, messages, step, servings, changes, note }) {
  let res;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, messages, step, servings, changes, note }),
    });
  } catch {
    throw NETWORK_ERROR;
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw body?.error ?? NETWORK_ERROR;
  return body;
}

// Cached recipe for page reloads; never triggers an extraction.
// Returns { video, recipe, extraction } or throws an error object { code, message }.
export async function getRecipe(videoId) {
  let res;
  try {
    res = await fetch(`/api/recipe/${encodeURIComponent(videoId)}`);
  } catch {
    throw NETWORK_ERROR;
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw body?.error ?? NETWORK_ERROR;
  return body;
}

// Dev only: ?fixture=dal-tadka loads public/fixtures/dal-tadka.json, costs nothing.
export async function getFixture(name) {
  const res = await fetch(`/fixtures/${encodeURIComponent(name)}.json`);
  if (!res.ok) throw { code: "not_cached", message: `No fixture named "${name}".` };
  return res.json();
}
