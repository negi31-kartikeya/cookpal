// The only place the app talks to OpenRouter. Returns the parsed JSON answer
// plus usage and cost, so every caller can log what it spent. Failed calls can
// cost money too, so errors carry `costUsd` when it is known.

import { errors } from "./errors.js";

const OPENROUTER_API = "https://openrouter.ai/api/v1";

export async function chatJson(
  env,
  { model, messages, timeoutMs = 30_000, provider = null, label = "request", lookupMissingCost = false },
) {
  if (!env.OPENROUTER_API_KEY) throw errors.upstream("reach the AI service (not configured)");

  const body = { model, messages, response_format: { type: "json_object" } };
  if (provider) body.provider = provider;

  const started = Date.now();
  let res;
  try {
    res = await fetch(`${OPENROUTER_API}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "X-Title": "CookPal",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    logFailure(label, model, err.name === "TimeoutError" ? "timeout" : err.message);
    throw errors.upstream(label === "extract" ? "read this video" : "reach the AI service");
  }

  const payload = await res.json().catch(() => null);
  const result = {
    id: payload?.id ?? null,
    model,
    provider: payload?.provider ?? null,
    latencyMs: Date.now() - started,
    promptTokens: payload?.usage?.prompt_tokens ?? null,
    completionTokens: payload?.usage?.completion_tokens ?? null,
    costUsd: payload?.usage?.cost ?? null,
    finishReason: payload?.choices?.[0]?.finish_reason ?? null,
  };
  if (result.costUsd == null && result.id && lookupMissingCost) {
    result.costUsd = await lookupCost(env, result.id);
  }

  const apiError = payload?.error ?? payload?.choices?.[0]?.error;
  if (!res.ok || !payload || apiError) {
    logFailure(label, model, `HTTP ${res.status}: ${apiError?.message ?? "no JSON body"}`);
    throw withCost(errors.upstream(label === "extract" ? "read this video" : "reach the AI service"), result.costUsd);
  }

  try {
    result.data = parseModelJson(payload.choices?.[0]?.message?.content);
  } catch (err) {
    logFailure(label, model, `${err.message} (finish_reason: ${result.finishReason})`);
    throw withCost(errors.upstream("read the AI's answer"), result.costUsd);
  }
  return result;
}

export function parseModelJson(content) {
  if (typeof content !== "string" || content.trim() === "") throw new Error("Model returned no content");
  // Some models wrap JSON in ``` fences even when asked not to.
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`Model output is not valid JSON: ${err.message}`);
  }
}

// Usage is sometimes missing from a response; OpenRouter's generation endpoint has the
// cost, but it can take a moment to appear.
async function lookupCost(env, id) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    try {
      const res = await fetch(`${OPENROUTER_API}/generation?id=${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
      });
      if (res.ok) return (await res.json()).data?.total_cost ?? null;
    } catch {
      // retry
    }
  }
  return null;
}

function withCost(err, costUsd) {
  err.costUsd = costUsd;
  return err;
}

function logFailure(label, model, reason) {
  console.error(JSON.stringify({ event: "openrouter_error", label, model, reason }));
}
