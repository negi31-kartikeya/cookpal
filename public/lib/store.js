// Browser storage that never throws (private mode, embedded views, full storage).
// Only light conveniences live here: remembered servings and per-recipe preferences.

function safe(storageName) {
  let storage = null;
  try {
    storage = window[storageName];
  } catch {
    storage = null;
  }
  return {
    get(key, fallback = null) {
      try {
        const value = storage?.getItem(key);
        return value == null ? fallback : JSON.parse(value);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        storage?.setItem(key, JSON.stringify(value));
      } catch {
        // ignore: storage unavailable or full
      }
    },
  };
}

export const local = safe("localStorage");
export const session = safe("sessionStorage");
