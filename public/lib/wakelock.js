// Keeps the screen on while it matters (waiting for a recipe, cooking).
// If the phone sleeps during extraction the browser may drop the request and the
// work is lost, so we hold a wake lock then too. Silently does nothing where unsupported.

let sentinel = null;
let wanted = false;

export async function keepScreenOn() {
  wanted = true;
  await acquire();
}

export async function releaseScreen() {
  wanted = false;
  try {
    await sentinel?.release();
  } catch {
    // already released
  }
  sentinel = null;
}

async function acquire() {
  if (!("wakeLock" in navigator) || sentinel) return;
  try {
    sentinel = await navigator.wakeLock.request("screen");
    sentinel.addEventListener("release", () => {
      sentinel = null;
    });
  } catch {
    // denied (e.g. low battery mode); nothing else to do
  }
}

// The browser releases the lock when the tab is hidden; take it back on return.
document.addEventListener("visibilitychange", () => {
  if (wanted && document.visibilityState === "visible") acquire();
});
