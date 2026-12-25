// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error("default electron safeStorage should not be called directly");
    },
    decryptString: () => {
      throw new Error("default electron safeStorage should not be called directly");
    },
  },
}));

import {
  LOGIN_CREDENTIALS_CHANNELS,
  normalizeCredentialServerKey,
} from "../shared/login-credentials";
import {
  LoginCredentialStore,
  registerLoginCredentialHandlers,
  type SafeStorageAdapter,
} from "./login-credentials";

function createFakeSafeStorage(available = true): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (buf: Buffer) => {
      const text = buf.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("decryption failed");
      return text.slice(4);
    },
  };
}

describe("normalizeCredentialServerKey", () => {
  it("normalizes protocol, host, default port, and trailing slashes", () => {
    expect(normalizeCredentialServerKey("HTTPS://API.Example.COM:443///")).toBe(
      "https://api.example.com",
    );
    expect(normalizeCredentialServerKey("http://localhost:8080/api/")).toBe(
      "http://localhost:8080/api",
    );
    expect(normalizeCredentialServerKey("http://intranet.local:80/")).toBe(
      "http://intranet.local",
    );
  });

  it("rejects empty, malformed, and non-http(s) URLs", () => {
    expect(normalizeCredentialServerKey("")).toBeNull();
    expect(normalizeCredentialServerKey("not-a-url")).toBeNull();
    expect(normalizeCredentialServerKey("ftp://example.com")).toBeNull();
    expect(normalizeCredentialServerKey("javascript:alert(1)")).toBeNull();
  });
});

describe("LoginCredentialStore", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  async function makeDir() {
    const dir = await mkdtemp(join(tmpdir(), "multica-login-creds-"));
    dirs.push(dir);
    return dir;
  }

  it("encrypts passwords via safeStorage, never writes plaintext to disk, and enforces username match on resolve", async () => {
    const dir = await makeDir();
    const safeStorage = createFakeSafeStorage(true);
    const store = new LoginCredentialStore(dir, safeStorage);

    const secret = "s3cr3t-p@ssw0rd!";
    await store.save({
      apiUrl: "https://server-a.example.com/",
      username: "Alice",
      password: secret,
      remember: true,
    });

    const diskRaw = await readFile(join(dir, "login-credentials.json"), "utf8");
    expect(diskRaw).not.toContain(secret);
    expect(diskRaw).toContain("Alice");

    if (process.platform !== "win32") {
      const fileStat = await stat(join(dir, "login-credentials.json"));
      expect(fileStat.mode & 0o777).toBe(0o600);
    }

    // Reload from disk in a fresh store instance.
    const reloaded = new LoginCredentialStore(dir, safeStorage);
    const loaded = await reloaded.load("HTTPS://SERVER-A.EXAMPLE.COM");
    expect(loaded).toEqual({
      canRememberPassword: true,
      saved: { username: "Alice", hasSavedPassword: true, remembered: true },
    });
    expect(JSON.stringify(loaded)).not.toContain(secret);

    expect(await reloaded.resolvePassword("https://server-a.example.com", "alice")).toBe(secret);
    expect(await reloaded.resolvePassword("https://server-a.example.com", "bob")).toBeNull();
  });

  it("isolates entries per server and clears only the target server", async () => {
    const dir = await makeDir();
    const store = new LoginCredentialStore(dir, createFakeSafeStorage(true));

    await store.save({
      apiUrl: "https://server-a.example.com",
      username: "alice",
      password: "password-a",
      remember: true,
    });
    await store.save({
      apiUrl: "https://server-b.example.com",
      username: "bob",
      password: "password-b",
      remember: true,
    });

    await store.clear("https://server-a.example.com/");
    expect((await store.load("https://server-a.example.com")).saved).toBeNull();
    expect((await store.load("https://server-b.example.com")).saved).toEqual({
      username: "bob",
      hasSavedPassword: true,
      remembered: true,
    });

    await store.save({
      apiUrl: "https://server-b.example.com",
      username: "bob",
      password: "password-b",
      remember: false,
    });
    expect((await store.load("https://server-b.example.com")).saved).toBeNull();
  });

  it("never stores plaintext password when safeStorage is unavailable and falls back to username-only", async () => {
    const dir = await makeDir();
    const unavailable = createFakeSafeStorage(false);
    const store = new LoginCredentialStore(dir, unavailable);

    const secret = "must-never-touch-disk-9876";
    await store.save({
      apiUrl: "https://intranet.local",
      username: "0011052",
      password: secret,
      remember: true,
    });

    const diskRaw = await readFile(join(dir, "login-credentials.json"), "utf8");
    expect(diskRaw).not.toContain(secret);
    expect(diskRaw).not.toContain("encryptedPassword");
    expect(diskRaw).toContain("0011052");

    const loaded = await store.load("https://intranet.local");
    expect(loaded).toEqual({
      canRememberPassword: false,
      saved: { username: "0011052", hasSavedPassword: false, remembered: true },
    });
    expect(await store.resolvePassword("https://intranet.local", "0011052")).toBeNull();
  });

  it("recovers cleanly from corrupted files and failed decryption", async () => {
    const dir = await makeDir();
    await writeFile(join(dir, "login-credentials.json"), "{ not-valid-json", "utf8");
    const store = new LoginCredentialStore(dir, createFakeSafeStorage(true));
    expect(await store.load("https://example.com")).toEqual({
      canRememberPassword: true,
      saved: null,
    });

    // Write valid JSON with undecryptable ciphertext.
    await writeFile(
      join(dir, "login-credentials.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "https://example.com": {
            username: "alice",
            encryptedPassword: Buffer.from("corrupted-cipher").toString("base64"),
            updatedAt: "2026-12-25T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );
    const store2 = new LoginCredentialStore(dir, createFakeSafeStorage(true));
    expect(await store2.resolvePassword("https://example.com", "alice")).toBeNull();
  });

  it("syncs updated passwords only when the same server and username already have a saved password", async () => {
    const dir = await makeDir();
    const safeStorage = createFakeSafeStorage(true);
    const store = new LoginCredentialStore(dir, safeStorage);

    await store.save({
      apiUrl: "https://server-a.example.com",
      username: "alice",
      password: "temp-password",
      remember: true,
    });

    // Different username is ignored.
    await store.syncPassword({
      apiUrl: "https://server-a.example.com",
      username: "bob",
      password: "bob-password",
    });
    expect(await store.resolvePassword("https://server-a.example.com", "alice")).toBe("temp-password");

    // Different server is ignored.
    await store.syncPassword({
      apiUrl: "https://server-b.example.com",
      username: "alice",
      password: "other-password",
    });
    expect((await store.load("https://server-b.example.com")).saved).toBeNull();

    // Matching server and username updates encrypted password.
    await store.syncPassword({
      apiUrl: "https://server-a.example.com/",
      username: "ALICE",
      password: "new-permanent-password",
    });
    expect(await store.resolvePassword("https://server-a.example.com", "alice")).toBe(
      "new-permanent-password",
    );
  });

  it("registers validated IPC handlers and cleans them up on dispose", async () => {
    const dir = await makeDir();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const fakeIpc = {
      handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, listener);
      }),
      removeHandler: vi.fn((channel: string) => {
        handlers.delete(channel);
      }),
    };

    const { dispose } = registerLoginCredentialHandlers(dir, {
      ipcMain: fakeIpc,
      safeStorage: createFakeSafeStorage(true),
    });

    expect(handlers.size).toBe(Object.values(LOGIN_CREDENTIALS_CHANNELS).length);

    const saveHandler = handlers.get(LOGIN_CREDENTIALS_CHANNELS.save)!;
    expect(() => saveHandler({}, { apiUrl: 123 })).toThrow(/Invalid login credential save payload/);

    await saveHandler({}, {
      apiUrl: "https://api.example.com",
      username: "alice",
      password: "secret",
      remember: true,
    });
    const resolved = await handlers.get(LOGIN_CREDENTIALS_CHANNELS.resolvePassword)!(
      {},
      { apiUrl: "https://api.example.com", username: "alice" },
    );
    expect(resolved).toBe("secret");

    dispose();
    expect(handlers.size).toBe(0);
  });
});
