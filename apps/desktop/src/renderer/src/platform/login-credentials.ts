import type { LoginCredentialAdapter } from "@multica/views/auth";

/**
 * Builds a Desktop LoginCredentialAdapter scoped to a specific server API URL.
 * Returns undefined if the preload bridge or apiUrl is unavailable.
 */
export function createDesktopLoginCredentialAdapter(
  apiUrl: string,
): LoginCredentialAdapter | undefined {
  const bridge = window.desktopAPI?.loginCredentials;
  if (!bridge || !apiUrl) return undefined;
  return {
    kind: "desktop_password",
    load: () => bridge.load(apiUrl),
    resolveSavedPassword: (username) => bridge.resolvePassword(apiUrl, username),
    saveOnLogin: ({ username, password, remember }) =>
      bridge.save({ apiUrl, username, password, remember }),
    clear: () => bridge.clear(apiUrl),
    syncPasswordIfSaved: ({ username, password }) =>
      bridge.syncPassword({ apiUrl, username, password }),
  };
}
