import { AppError, errors } from "./errors.js";

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function errorResponse(err) {
  if (err instanceof AppError) return json({ ok: false, error: err.toJSON() }, err.status);
  return json(
    { ok: false, error: { code: "internal", message: "Something went wrong on our side. Please try again." } },
    500,
  );
}

const MAX_BODY_BYTES = 20_000;

export async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw errors.badRequest("Request is too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw errors.badRequest("Request body must be JSON.");
  }
}
