import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ipcMain as electronIpcMain, safeStorage as electronSafeStorage } from "electron";
import {
  LOGIN_CREDENTIALS_CHANNELS,
  normalizeCredentialServerKey,
  type DesktopLoginCredentialsLoadResult,
  type DesktopLoginCredentialsSaveInput,
  type DesktopLoginCredentialsSyncInput,
} from "../shared/login-credentials";

const CREDENTIALS_FILENAME = "login-credentials.json";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredLoginCredentialEntry {
  username: string;
  encryptedPassword?: string;
  updatedAt: string;
}

interface LoginCredentialsFile {
  version: 1;
  entries: Record<string, StoredLoginCredentialEntry>;
}

function emptyStoreFile(): LoginCredentialsFile {
  return { version: 1, entries: {} };
}

export class LoginCredentialStore {
  private readonly filePath: string;
  private readonly safeStorage: SafeStorageAdapter;
  private data: LoginCredentialsFile = emptyStoreFile();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string, safeStorageAdapter: SafeStorageAdapter = electronSafeStorage) {
    this.filePath = join(userDataDir, CREDENTIALS_FILENAME);
    this.safeStorage = safeStorageAdapter;
  }

  isEncryptionAvailable(): boolean {
    try {
      return this.safeStorage.isEncryptionAvailable() === true;
    } catch {
      return false;
    }
  }

  async load(apiUrl: string): Promise<DesktopLoginCredentialsLoadResult> {
    await this.ensureLoaded();
    const canRememberPassword = this.isEncryptionAvailable();
    const key = normalizeCredentialServerKey(apiUrl);
    if (!key) {
      return { canRememberPassword, saved: null };
    }
    const entry = this.data.entries[key];
    if (!entry || !entry.username) {
      return { canRememberPassword, saved: null };
    }
    return {
      canRememberPassword,
      saved: {
        username: entry.username,
        hasSavedPassword: Boolean(canRememberPassword && entry.encryptedPassword),
        remembered: true,
      },
    };
  }

  async resolvePassword(apiUrl: string, username: string): Promise<string | null> {
    await this.ensureLoaded();
    if (!this.isEncryptionAvailable()) return null;
    const key = normalizeCredentialServerKey(apiUrl);
    const requestedUser = typeof username === "string" ? username.trim().toLowerCase() : "";
    if (!key || !requestedUser) return null;

    const entry = this.data.entries[key];
    if (!entry?.encryptedPassword) return null;
    if (entry.username.trim().toLowerCase() !== requestedUser) return null;

    try {
      return this.safeStorage.decryptString(Buffer.from(entry.encryptedPassword, "base64"));
    } catch {
      return null;
    }
  }

  async save(input: DesktopLoginCredentialsSaveInput): Promise<void> {
    const key = normalizeCredentialServerKey(input.apiUrl);
    if (!key) return;
    await this.ensureLoaded();

    if (!input.remember) {
      if (key in this.data.entries) {
        delete this.data.entries[key];
        await this.persist();
      }
      return;
    }

    const username = typeof input.username === "string" ? input.username.trim() : "";
    if (!username) return;

    const entry: StoredLoginCredentialEntry = {
      username,
      updatedAt: new Date().toISOString(),
    };

    // Never persist plaintext or weakly obfuscated passwords when OS encryption is unavailable.
    if (
      typeof input.password === "string" &&
      input.password.length > 0 &&
      this.isEncryptionAvailable()
    ) {
      try {
        entry.encryptedPassword = this.safeStorage
          .encryptString(input.password)
          .toString("base64");
      } catch {
        // Degrade to username-only storage if encryption throws unexpectedly.
      }
    }

    this.data.entries[key] = entry;
    await this.persist();
  }

  async clear(apiUrl: string): Promise<void> {
    const key = normalizeCredentialServerKey(apiUrl);
    if (!key) return;
    await this.ensureLoaded();
    if (!(key in this.data.entries)) return;
    delete this.data.entries[key];
    await this.persist();
  }

  async syncPassword(input: DesktopLoginCredentialsSyncInput): Promise<void> {
    const key = normalizeCredentialServerKey(input.apiUrl);
    const username = typeof input.username === "string" ? input.username.trim() : "";
    if (!key || !username || typeof input.password !== "string" || input.password.length === 0) {
      return;
    }
    await this.ensureLoaded();
    const existing = this.data.entries[key];
    if (!existing || !existing.encryptedPassword) return;
    if (existing.username.trim().toLowerCase() !== username.toLowerCase()) return;
    if (!this.isEncryptionAvailable()) return;

    try {
      existing.encryptedPassword = this.safeStorage
        .encryptString(input.password)
        .toString("base64");
      existing.updatedAt = new Date().toISOString();
    } catch {
      return;
    }
    await this.persist();
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.readFromDisk().finally(() => {
        this.loaded = true;
        this.loadPromise = null;
      });
    }
    await this.loadPromise;
  }

  private async readFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<LoginCredentialsFile>;
      if (!parsed || typeof parsed !== "object" || !parsed.entries || typeof parsed.entries !== "object") {
        this.data = emptyStoreFile();
        return;
      }
      const entries: Record<string, StoredLoginCredentialEntry> = {};
      for (const [rawKey, rawValue] of Object.entries(parsed.entries)) {
        const key = normalizeCredentialServerKey(rawKey);
        if (!key || !rawValue || typeof rawValue !== "object") continue;
        const username = typeof rawValue.username === "string" ? rawValue.username.trim() : "";
        if (!username) continue;
        entries[key] = {
          username,
          encryptedPassword:
            typeof rawValue.encryptedPassword === "string" && rawValue.encryptedPassword.length > 0
              ? rawValue.encryptedPassword
              : undefined,
          updatedAt:
            typeof rawValue.updatedAt === "string" && rawValue.updatedAt.length > 0
              ? rawValue.updatedAt
              : new Date().toISOString(),
        };
      }
      this.data = { version: 1, entries };
    } catch {
      this.data = emptyStoreFile();
    }
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.data, null, 2);
    const task = this.writeQueue.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmpPath = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmpPath, snapshot, { encoding: "utf8", mode: 0o600 });
        try {
          await chmod(tmpPath, 0o600);
        } catch {
          // chmod is best-effort on non-POSIX filesystems.
        }
        await rename(tmpPath, this.filePath);
      } catch (err) {
        await unlink(tmpPath).catch(() => {});
        throw err;
      }
    });
    this.writeQueue = task.catch(() => {});
    return task;
  }
}

interface IpcMainLike {
  handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => void;
  removeHandler: (channel: string) => void;
}

export function registerLoginCredentialHandlers(
  userDataDir: string,
  options?: {
    ipcMain?: IpcMainLike;
    safeStorage?: SafeStorageAdapter;
  },
): { store: LoginCredentialStore; dispose: () => void } {
  const ipc = options?.ipcMain ?? electronIpcMain;
  const store = new LoginCredentialStore(userDataDir, options?.safeStorage);

  ipc.handle(LOGIN_CREDENTIALS_CHANNELS.load, (_event, apiUrl) => {
    if (typeof apiUrl !== "string") {
      return { canRememberPassword: store.isEncryptionAvailable(), saved: null };
    }
    return store.load(apiUrl);
  });

  ipc.handle(LOGIN_CREDENTIALS_CHANNELS.resolvePassword, (_event, payload) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      typeof (payload as { apiUrl?: unknown }).apiUrl !== "string" ||
      typeof (payload as { username?: unknown }).username !== "string"
    ) {
      return null;
    }
    const { apiUrl, username } = payload as { apiUrl: string; username: string };
    return store.resolvePassword(apiUrl, username);
  });

  ipc.handle(LOGIN_CREDENTIALS_CHANNELS.save, (_event, payload) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      typeof (payload as { apiUrl?: unknown }).apiUrl !== "string" ||
      typeof (payload as { username?: unknown }).username !== "string" ||
      typeof (payload as { password?: unknown }).password !== "string" ||
      typeof (payload as { remember?: unknown }).remember !== "boolean"
    ) {
      throw new Error("Invalid login credential save payload");
    }
    return store.save(payload as DesktopLoginCredentialsSaveInput);
  });

  ipc.handle(LOGIN_CREDENTIALS_CHANNELS.clear, (_event, apiUrl) => {
    if (typeof apiUrl !== "string") return;
    return store.clear(apiUrl);
  });

  ipc.handle(LOGIN_CREDENTIALS_CHANNELS.syncPassword, (_event, payload) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      typeof (payload as { apiUrl?: unknown }).apiUrl !== "string" ||
      typeof (payload as { username?: unknown }).username !== "string" ||
      typeof (payload as { password?: unknown }).password !== "string"
    ) {
      throw new Error("Invalid login credential sync payload");
    }
    return store.syncPassword(payload as DesktopLoginCredentialsSyncInput);
  });

  return {
    store,
    dispose: () => {
      for (const channel of Object.values(LOGIN_CREDENTIALS_CHANNELS)) {
        ipc.removeHandler(channel);
      }
    },
  };
}
