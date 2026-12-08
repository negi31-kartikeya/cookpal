// Shared fakes for tests: no real network, no real KV, no real keys.

export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// In-memory stand-in for a Workers KV namespace.
export function fakeKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      const value = store.get(key);
      if (value == null) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
  };
}

// Replaces global fetch. `routes` maps a name to a handler; the request is
// routed by host/path. Returns the list of calls made.
export function installFakeFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    let name;
    if (u.hostname === "www.googleapis.com") name = "youtube";
    else if (u.hostname === "openrouter.ai" && u.pathname.endsWith("/generation")) name = "generation";
    else if (u.hostname === "openrouter.ai") name = "openrouter";
    else if (u.pathname === "/oembed") name = "oembed";
    calls.push({ name, url: u, body: init?.body ? JSON.parse(init.body) : null });
    if (!routes[name]) throw new Error(`unexpected fetch: ${url}`);
    return routes[name](u, init, calls);
  };
  return calls;
}

export function silenceLogs() {
  console.log = () => {};
  console.error = () => {};
}

export function youtubeItem(overrides = {}) {
  return {
    items: [
      {
        snippet: {
          title: "Dal Tadka | Dhaba style",
          channelTitle: "Some Kitchen",
          description: "Ingredients: 1 cup toor dal, 1 tsp jeera...",
          liveBroadcastContent: "none",
          thumbnails: { high: { url: "https://i.ytimg.com/hq.jpg" } },
          ...overrides.snippet,
        },
        contentDetails: { duration: "PT6M42S", ...overrides.contentDetails },
        status: { privacyStatus: "public", embeddable: true, ...overrides.status },
      },
    ],
  };
}

// An OpenRouter chat completion whose answer is `answer` (an object).
export const modelAnswer = (answer, cost = 0.0002) =>
  jsonResponse({ id: "gen-test", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { cost } });
