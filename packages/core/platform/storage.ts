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

/** SSR-safe, try/catch-guarded sessionStorage. Degrades gracefully when storage is blocked. */
export const defaultSessionStorage: StorageAdapter = {
  getItem: (k) => {
    if (typeof window === "undefined") return null;
    try {
      return window.sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(k, v);
    } catch {
      // Ignore storage quota or private-mode errors; in-memory state remains intact.
    }
  },
  removeItem: (k) => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.removeItem(k);
    } catch {
      // Ignore storage access errors.
    }
  },
  keys: () => {
    if (typeof window === "undefined") return [];
    try {
      return Object.keys(window.sessionStorage);
    } catch {
      return [];
    }
  },
};
