import type { StorageAdapter } from "../types/storage";

/** SSR-safe localStorage. Works in both Next.js (SSR) and Electron (always client). */
export const defaultStorage: StorageAdapter = {
  getItem: (k) =>
    typeof window !== "undefined" ? localStorage.getItem(k) : null,
  setItem: (k, v) => {
    if (typeof window !== "undefined") localStorage.setItem(k, v);
  },
  removeItem: (k) => {
    if (typeof window !== "undefined") localStorage.removeItem(k);
  },
  keys: () => {
    if (typeof window === "undefined") return [];
    return Object.keys(localStorage);
  },
};

function resolveSessionStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof globalThis !== "undefined" && "sessionStorage" in globalThis && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
    return null;
  } catch {
    return null;
  }
}

/** SSR-safe, try/catch-guarded sessionStorage. Degrades gracefully when storage is blocked. */
export const defaultSessionStorage: StorageAdapter = {
  getItem: (k) => {
    const store = resolveSessionStorage();
    if (!store) return null;
    try {
      return store.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    const store = resolveSessionStorage();
    if (!store) return;
    try {
      store.setItem(k, v);
    } catch {
      // Ignore storage quota or private-mode errors; in-memory state remains intact.
    }
  },
  removeItem: (k) => {
    const store = resolveSessionStorage();
    if (!store) return;
    try {
      store.removeItem(k);
    } catch {
      // Ignore storage access errors.
    }
  },
  keys: () => {
    const store = resolveSessionStorage();
    if (!store) return [];
    try {
      return Object.keys(store);
    } catch {
      return [];
    }
  },
};
