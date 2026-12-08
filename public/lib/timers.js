// Step timers that keep running while you move between steps or screens.
// Time is computed from an end timestamp, not by counting ticks, so it stays
// right even when the phone throttles a background tab. Timers are saved for the
// browser session, so a reload doesn't lose them.

import { session } from "./store.js";
import { ring, unlockAudio } from "./alarm.js";

// A finished timer only rings if it finished recently (e.g. not after a reload hours later).
const RING_IF_FINISHED_WITHIN_MS = 10 * 60 * 1000;

let videoId = null;
let timers = new Map(); // step number → { step, label, duration, endAt, remaining, done }
let tick = null;
const listeners = new Set();

export function useRecipe(id) {
  if (id === videoId) return;
  videoId = id;
  timers = new Map((session.get(`timers:${id}`, []) ?? []).map((t) => [t.step, t]));
  ensureTicking();
}

export const get = (step) => timers.get(step) ?? null;
export const all = () => [...timers.values()].sort((a, b) => a.step - b.step);

// Milliseconds left (0 when done).
export function remainingMs(timer) {
  if (!timer) return 0;
  if (timer.done) return 0;
  return timer.endAt ? Math.max(0, timer.endAt - Date.now()) : timer.remaining;
}

export function start(step, seconds, label) {
  unlockAudio(); // we're inside a tap, so the browser allows sound later
  timers.set(step, { step, label, duration: seconds * 1000, endAt: Date.now() + seconds * 1000, remaining: null, done: false });
  changed();
}

export function pause(step) {
  const t = timers.get(step);
  if (!t || !t.endAt) return;
  t.remaining = Math.max(0, t.endAt - Date.now());
  t.endAt = null;
  changed();
}

export function resume(step) {
  const t = timers.get(step);
  if (!t || t.endAt || t.done) return;
  unlockAudio();
  t.endAt = Date.now() + t.remaining;
  t.remaining = null;
  changed();
}

export function reset(step) {
  timers.delete(step);
  changed();
}

// fn(kind) is called with "change" when a timer starts/stops/finishes, and with
// "tick" twice a second while any is running. Returns an unsubscribe function.
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function changed() {
  if (videoId) session.set(`timers:${videoId}`, all());
  ensureTicking();
  listeners.forEach((fn) => fn("change"));
}

function ensureTicking() {
  const running = all().some((t) => t.endAt && !t.done);
  if (running && !tick) tick = setInterval(onTick, 500);
  if (!running && tick) {
    clearInterval(tick);
    tick = null;
  }
}

function onTick() {
  let finished = false;
  for (const t of timers.values()) {
    if (!t.endAt || t.done || Date.now() < t.endAt) continue;
    t.done = true;
    finished = true;
    if (Date.now() - t.endAt < RING_IF_FINISHED_WITHIN_MS) {
      ring({ title: `Time's up: step ${t.step}`, detail: t.label, href: `#/r/${videoId}/cook/${t.step}` });
    }
  }
  if (finished) changed();
  else listeners.forEach((fn) => fn("tick"));
}
