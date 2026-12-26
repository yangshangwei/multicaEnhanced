export interface SavedLoginCredentialSummary {
  username: string;
  /** True only when a platform encrypted password is stored for this username. */
  hasSavedPassword: boolean;
  /** Initial checkbox value when loaded. */
  remembered: boolean;
}

export interface LoginCredentialLoadResult {
  canRememberPassword: boolean;
  saved: SavedLoginCredentialSummary | null;
}

export interface LoginCredentialAdapter {
  /**
   * "desktop_password": Desktop client. Supports OS-encrypted password storage
   * when `canRememberPassword` is true, or falls back to username-only when false.
   * "web_session": Web client. Never stores passwords; manages username memory
   * and session-duration preference.
   */
  kind: "desktop_password" | "web_session";
  /**
   * Loads current saved summary (never returns plaintext password to UI state)
   * and reports live platform capability (e.g. safeStorage availability).
   */
  load: () => Promise<LoginCredentialLoadResult>;
  /**
   * Resolves the encrypted password solely at submit time when the user submits
   * without editing the saved password sentinel. Never called on mount.
   */
  resolveSavedPassword?: (username: string) => Promise<string | null>;
  /**
   * Persists credentials/preferences after a successful login.
   * When `remember` is false, clears saved credentials/username.
   */
  saveOnLogin: (input: {
    username: string;
    password: string;
    remember: boolean;
  }) => Promise<void>;
  /** Immediately clears saved credentials (Desktop "Clear saved" button). */
  clear: () => Promise<void>;
  /**
   * Called after forced password change (`mode === "change"`) succeeds so
   * Desktop can update an existing saved entry for the same username.
   */
  syncPasswordIfSaved?: (input: {
    username: string;
    password: string;
  }) => Promise<void>;
}
