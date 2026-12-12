// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (buf: Buffer) => {
      const text = buf.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("invalid cipher");
      return text.slice(4);
    },
  },
}));

import { AIAssistConfigStore } from "./store";

describe("AIAssistConfigStore", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("encrypts API keys via safeStorage and never leaks plaintext to disk or snapshots", async () => {
    const dir = await mkdtemp(join(tmpdir(), "multica-ai-store-"));
    dirs.push(dir);
    const store = new AIAssistConfigStore(dir);
    await store.load();

    const secret = "sk-super-secret-value-9a3f";
    const snap = await store.upsertProvider({
      name: "Corp Gateway",
      kind: "corp_gateway",
      baseUrl: "https://llm.corp.internal/v1",
      model: "qwen3-coder",
      apiKey: secret,
    });

    expect(snap.providers).toHaveLength(1);
    expect(snap.providers[0]?.hasApiKey).toBe(true);
    expect(snap.providers[0]?.apiKeyMask).toContain(secret.slice(-4));
    expect(JSON.stringify(snap)).not.toContain(secret);

    const diskRaw = await readFile(join(dir, "ai-assist-config.json"), "utf8");
    expect(diskRaw).not.toContain(secret);

    const decrypted = store.decryptProviderKey(snap.providers[0]!.id);
    expect(decrypted).toBe(secret);
  });

  it("persists mode, feature assignments, and provider priority order across reloads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "multica-ai-store-"));
    dirs.push(dir);
    const store = new AIAssistConfigStore(dir);
    await store.load();

    const s1 = await store.upsertProvider({
      name: "Local Ollama",
      kind: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
    });
    const s2 = await store.upsertProvider({
      name: "Backup Gateway",
      kind: "openai_compatible",
      baseUrl: "https://gw.example.internal/v1",
      model: "gpt-5-mini",
    });
    const [first, second] = s2.providers;
    await store.reorderProviders([second!.id, first!.id]);
    await store.updateConfig({
      mode: "auto",
      featureAssignments: { recommend_creators: first!.id },
    });

    const reloaded = new AIAssistConfigStore(dir);
    const snap = await reloaded.load();
    expect(snap.mode).toBe("auto");
    expect(snap.providers.map((item) => item.name)).toEqual(["Backup Gateway", "Local Ollama"]);
    expect(snap.featureAssignments.recommend_creators).toBe(first!.id);
    expect(s1.revision).toBeLessThan(snap.revision);
  });

  it("clears stored key only when clearApiKey is explicitly requested", async () => {
    const dir = await mkdtemp(join(tmpdir(), "multica-ai-store-"));
    dirs.push(dir);
    const store = new AIAssistConfigStore(dir);
    await store.load();

    const secret = "sk-keep-me-1234";
    const created = await store.upsertProvider({
      name: "Test",
      kind: "openai_compatible",
      baseUrl: "http://127.0.0.1:14592/v1",
      model: "mock",
      apiKey: secret,
    });
    const id = created.providers[0]!.id;

    const updated = await store.upsertProvider({
      id,
      name: "Test Renamed",
      kind: "openai_compatible",
      baseUrl: "http://127.0.0.1:14592/v1",
      model: "mock-v2",
    });
    expect(updated.providers[0]?.hasApiKey).toBe(true);
    expect(store.decryptProviderKey(id)).toBe(secret);

    const cleared = await store.upsertProvider({
      id,
      name: "Test Renamed",
      kind: "openai_compatible",
      baseUrl: "http://127.0.0.1:14592/v1",
      model: "mock-v2",
      clearApiKey: true,
    });
    expect(cleared.providers[0]?.hasApiKey).toBe(false);
    expect(store.decryptProviderKey(id)).toBe("");
  });
});
