import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLoggedInCookie, setLoggedInCookie } from "./auth-cookie";
import {
  WEB_KEEP_SIGNED_IN_KEY,
  WEB_REMEMBERED_USERNAME_KEY,
  createWebLoginCredentialAdapter,
  getWebKeepSignedInPreference,
} from "./login-credentials";

describe("web auth-cookie persistence", () => {
  const cookieWrites: string[] = [];
  const originalCookieDescriptor = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "cookie",
  );

  beforeEach(() => {
    cookieWrites.length = 0;
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => cookieWrites.join("; "),
      set: (value: string) => {
        cookieWrites.push(value);
      },
    });
  });

  afterEach(() => {
    if (originalCookieDescriptor) {
      Object.defineProperty(document, "cookie", originalCookieDescriptor);
    }
  });

  it("writes a persistent cookie by default and when persistent is true", () => {
    setLoggedInCookie();
    setLoggedInCookie({ persistent: true });
    expect(cookieWrites[0]).toBe("multica_logged_in=1; path=/; max-age=31536000; samesite=lax");
    expect(cookieWrites[1]).toBe("multica_logged_in=1; path=/; max-age=31536000; samesite=lax");
  });

  it("omits max-age to issue a browser session cookie when persistent is false", () => {
    setLoggedInCookie({ persistent: false });
    expect(cookieWrites[0]).toBe("multica_logged_in=1; path=/; samesite=lax");
    expect(cookieWrites[0]).not.toContain("max-age");
  });

  it("clears the cookie via max-age=0", () => {
    clearLoggedInCookie();
    expect(cookieWrites[0]).toBe("multica_logged_in=; path=/; max-age=0");
  });
});

describe("web login credential adapter", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("defaults to no saved entry and persistent preference when storage is empty", async () => {
    const adapter = createWebLoginCredentialAdapter();
    expect(adapter.kind).toBe("web_session");
    expect(getWebKeepSignedInPreference()).toBe(true);
    expect(await adapter.load()).toEqual({
      canRememberPassword: false,
      saved: null,
    });
  });

  it("stores only the username and keep-signed-in flag, never the password", async () => {
    const adapter = createWebLoginCredentialAdapter();
    const secret = "never-persist-this-password!";

    await adapter.saveOnLogin({
      username: "  alice  ",
      password: secret,
      remember: true,
    });

    expect(window.localStorage.getItem(WEB_REMEMBERED_USERNAME_KEY)).toBe("alice");
    expect(window.localStorage.getItem(WEB_KEEP_SIGNED_IN_KEY)).toBe("1");
    expect(getWebKeepSignedInPreference()).toBe(true);
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i)!;
      expect(window.localStorage.getItem(key)).not.toContain(secret);
    }

    expect(await adapter.load()).toEqual({
      canRememberPassword: false,
      saved: { username: "alice", hasSavedPassword: false, remembered: true },
    });
  });

  it("clears remembered username and persists session-only preference when unchecked", async () => {
    const adapter = createWebLoginCredentialAdapter();
    await adapter.saveOnLogin({
      username: "alice",
      password: "secret",
      remember: true,
    });
    await adapter.saveOnLogin({
      username: "alice",
      password: "secret",
      remember: false,
    });

    expect(window.localStorage.getItem(WEB_REMEMBERED_USERNAME_KEY)).toBeNull();
    expect(window.localStorage.getItem(WEB_KEEP_SIGNED_IN_KEY)).toBe("0");
    expect(getWebKeepSignedInPreference()).toBe(false);
    expect(await adapter.load()).toEqual({
      canRememberPassword: false,
      saved: { username: "", hasSavedPassword: false, remembered: false },
    });
  });

  it("degrades safely when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });

    const adapter = createWebLoginCredentialAdapter();
    expect(getWebKeepSignedInPreference()).toBe(true);
    await expect(adapter.load()).resolves.toEqual({
      canRememberPassword: false,
      saved: null,
    });
    await expect(
      adapter.saveOnLogin({ username: "alice", password: "secret", remember: true }),
    ).resolves.toBeUndefined();
    await expect(adapter.clear()).resolves.toBeUndefined();
  });
});
