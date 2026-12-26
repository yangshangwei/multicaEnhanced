export const LOGIN_CREDENTIALS_CHANNELS = {
  load: "login-credentials:load",
  resolvePassword: "login-credentials:resolve-password",
  save: "login-credentials:save",
  clear: "login-credentials:clear",
  syncPassword: "login-credentials:sync-password",
} as const;

export interface DesktopSavedLoginCredentialSummary {
  username: string;
  hasSavedPassword: boolean;
  remembered: boolean;
}

export interface DesktopLoginCredentialsLoadResult {
  canRememberPassword: boolean;
  saved: DesktopSavedLoginCredentialSummary | null;
}

export interface DesktopLoginCredentialsSaveInput {
  apiUrl: string;
  username: string;
  password: string;
  remember: boolean;
}

export interface DesktopLoginCredentialsSyncInput {
  apiUrl: string;
  username: string;
  password: string;
}

export interface DesktopLoginCredentialsAPI {
  load: (apiUrl: string) => Promise<DesktopLoginCredentialsLoadResult>;
  resolvePassword: (apiUrl: string, username: string) => Promise<string | null>;
  save: (input: DesktopLoginCredentialsSaveInput) => Promise<void>;
  clear: (apiUrl: string) => Promise<void>;
  syncPassword: (input: DesktopLoginCredentialsSyncInput) => Promise<void>;
}

/**
 * Normalizes a server API URL into a stable storage key so trailing slashes,
 * casing differences, and default ports do not create duplicate entries.
 * Returns null for empty or non-http(s) URLs.
 */
export function normalizeCredentialServerKey(apiUrl: string): string | null {
  if (typeof apiUrl !== "string") return null;
  const trimmed = apiUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return pathname && pathname !== "/"
      ? `${protocol}//${host}${pathname}`
      : `${protocol}//${host}`;
  } catch {
    return null;
  }
}
