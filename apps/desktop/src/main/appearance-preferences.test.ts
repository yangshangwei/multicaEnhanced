// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appearancePreferencesPath, loadAppearancePreferenceStore } from "./appearance-preferences";
import { DESKTOP_SKINS, parseAppearancePatch } from "../shared/appearance";

describe("desktop appearance preferences", () => {
  let directory: string;
  let file: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "multica-appearance-"));
    file = appearancePreferencesPath(directory);
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it("migrates legacy mode once and restores both preferences after a restart", async () => {
    const store = await loadAppearancePreferenceStore(file);
    expect(store.get()).toEqual({ skin: "prism", colorMode: "system" });
    await store.migrateLegacy("dark");
    await store.set({ skin: "soft-spatial" });
    const restored = await loadAppearancePreferenceStore(file);
    await restored.migrateLegacy("light");
    expect(restored.get()).toEqual({ skin: "soft-spatial", colorMode: "dark" });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(restored.get());
  });

  it("merges independent concurrent window patches at write time", async () => {
    const store = await loadAppearancePreferenceStore(file);
    await Promise.all([store.set({ skin: "nord" }), store.set({ colorMode: "dark" }), store.set({ skin: "grove" })]);
    expect(store.get()).toEqual({ skin: "grove", colorMode: "dark" });
  });

  it("does not let a late first-window migration overwrite an explicit choice", async () => {
    const store = await loadAppearancePreferenceStore(file);
    await Promise.all([store.set({ skin: "glass", colorMode: "light" }), store.migrateLegacy("dark")]);
    expect(store.get()).toEqual({ skin: "glass", colorMode: "light" });
  });

  it("retains committed values on failed persistence and recovers the queue", async () => {
    const store = await loadAppearancePreferenceStore(file);
    await store.set({ skin: "paper" });
    await mkdir(`${file}.tmp`);
    await expect(store.set({ skin: "nord" })).rejects.toThrow();
    expect(store.get().skin).toBe("paper");
    await rm(`${file}.tmp`, { recursive: true });
    await store.set({ colorMode: "dark" });
    expect((await loadAppearancePreferenceStore(file)).get()).toEqual({ skin: "paper", colorMode: "dark" });
  });

  it.each(["{", '{"skin":"unknown","colorMode":"dark"}', '{"skin":"paper"}'])("repairs invalid preferences %s", async (raw) => {
    await writeFile(file, raw);
    const store = await loadAppearancePreferenceStore(file);
    expect(store.get()).toEqual({ skin: "prism", colorMode: "system" });
    await store.migrateLegacy("light");
    expect((await loadAppearancePreferenceStore(file)).get().colorMode).toBe("light");
  });

  it("accepts all twelve skins and independent color modes at the IPC boundary", () => {
    for (const skin of DESKTOP_SKINS) expect(parseAppearancePatch({ skin })).toEqual({ skin });
    for (const colorMode of ["light", "dark", "system"]) expect(parseAppearancePatch({ colorMode })).toEqual({ colorMode });
    for (const value of [null, [], {}, "paper", { skin: "custom" }, { colorMode: "auto" }, { skin: "nord", unknown: true }, { skin: undefined }]) expect(parseAppearancePatch(value)).toBeNull();
  });
});
