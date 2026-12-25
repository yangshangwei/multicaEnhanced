import type { LoginCredentialAdapter } from "@multica/views/auth";

export const WEB_REMEMBERED_USERNAME_KEY = "multica_remembered_username";
export const WEB_KEEP_SIGNED_IN_KEY = "multica_keep_signed_in";

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or restricted privacy-mode failures.
  }
}

function removeStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Returns the persisted "Keep signed in" preference for Web sessions.
 * Defaults to true when unset so legacy and default sessions remain persistent.
 */
export function getWebKeepSignedInPreference(): boolean {
  return readStorage(WEB_KEEP_SIGNED_IN_KEY) !== "0";
}

/**
 * Web credential adapter: never persists passwords in browser storage.
 * Stores only the remembered username (when opted in) and session-persistence
 * preference, delegating password autofill to the native browser password manager.
 */
export function createWebLoginCredentialAdapter(): LoginCredentialAdapter {
  return {
    kind: "web_session",
    async load() {
      const rawKeep = readStorage(WEB_KEEP_SIGNED_IN_KEY);
      const rawUsername = readStorage(WEB_REMEMBERED_USERNAME_KEY);
      const username = rawUsername?.trim() ?? "";
      if (rawKeep === null && !username) {
        return { canRememberPassword: false, saved: null };
      }
      const remembered = rawKeep !== "0";
      return {
        canRememberPassword: false,
        saved: {
          username: remembered ? username : "",
          hasSavedPassword: false,
          remembered,
        },
      };
    },
    async saveOnLogin({ username, remember }) {
      writeStorage(WEB_KEEP_SIGNED_IN_KEY, remember ? "1" : "0");
      const trimmed = username.trim();
      if (remember && trimmed) {
        writeStorage(WEB_REMEMBERED_USERNAME_KEY, trimmed);
      } else {
        removeStorage(WEB_REMEMBERED_USERNAME_KEY);
      }
    },
    async clear() {
      removeStorage(WEB_REMEMBERED_USERNAME_KEY);
    },
  };
}
