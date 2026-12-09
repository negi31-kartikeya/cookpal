// Protections around money: a daily spend cap for the whole app and a daily
// limit of new (uncached) videos per visitor. Both live in KV, so they are
// approximate: KV writes can take up to ~60 s to reach other locations, and two
// requests at the same moment can both pass. Fine for a POC.
//
// Settings are read from KV first, so they can be changed without a deploy:
//   npx wrangler kv key put --binding=KV --remote "config:daily_spend_cap_usd" "5"
//   npx wrangler kv key put --binding=KV --remote "config:visitor_daily_limit" "20"
//   npx wrangler kv key put --binding=KV --remote "config:visitor_daily_chats" "80"
// If no KV value is set, the wrangler.jsonc var is used, then the default below.

import { errors } from "./errors.js";

const DEFAULTS = { daily_spend_cap_usd: 2, visitor_daily_limit: 10, visitor_daily_chats: 40 };
const TWO_DAYS = 2 * 24 * 3600;
const ONE_WEEK = 7 * 24 * 3600;

export async function getSetting(env, name) {
  const candidates = [await env.KV.get(`config:${name}`), env[name.toUpperCase()]];
  for (const value of candidates) {
    if (value == null || String(value).trim() === "") continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return DEFAULTS[name];
}

const today = () => new Date().toISOString().slice(0, 10); // UTC day

export async function checkBudget(env) {
  const cap = await getSetting(env, "daily_spend_cap_usd");
  const spent = await spentToday(env);
  if (spent >= cap) {
    console.log(JSON.stringify({ event: "budget_exhausted", spent_usd: spent, cap_usd: cap }));
    throw errors.budgetExhausted();
  }
  return { cap, spent };
}

export async function spentToday(env) {
  return Number((await env.KV.get(`spend:${today()}`)) ?? 0) || 0;
}

export async function recordSpend(env, usd) {
  if (!(usd > 0)) return;
  const key = `spend:${today()}`;
  const total = Math.round(((await spentToday(env)) + usd) * 1e6) / 1e6;
  await env.KV.put(key, String(total), { expirationTtl: ONE_WEEK });
}

// Counts one new video against this visitor's daily allowance, or throws.
// Visitors are identified by a hash of their IP plus the date (the raw IP is never stored).
export async function claimVisitorSlot(env, request) {
  const limit = await getSetting(env, "visitor_daily_limit");
  const key = `visitor:${today()}:${await visitorId(request)}`;
  const used = Number((await env.KV.get(key)) ?? 0) || 0;
  if (used >= limit) throw errors.visitorLimit(limit);
  await env.KV.put(key, String(used + 1), { expirationTtl: TWO_DAYS });
  return { used: used + 1, limit };
}

async function visitorId(request) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const bytes = new TextEncoder().encode(`${today()}|${ip}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Same idea for chat questions, with their own (higher) daily allowance.
export async function claimChatSlot(env, request) {
  const limit = await getSetting(env, "visitor_daily_chats");
  const key = `chat:${today()}:${await visitorId(request)}`;
  const used = Number((await env.KV.get(key)) ?? 0) || 0;
  if (used >= limit) throw errors.chatLimit(limit);
  await env.KV.put(key, String(used + 1), { expirationTtl: TWO_DAYS });
  return { used: used + 1, limit };
}
