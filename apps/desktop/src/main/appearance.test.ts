// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow, IpcMainEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPEARANCE_CHANNELS } from "../shared/appearance";

const mock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const state = { mode: "system", systemDark: false, updated: () => {} };
  return { handlers, listeners, state };
});
vi.mock("electron", () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) => mock.listeners.set(channel, listener),
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mock.handlers.set(channel, handler),
    removeListener: (channel: string) => mock.listeners.delete(channel),
    removeHandler: (channel: string) => mock.handlers.delete(channel),
  },
  nativeTheme: {
    get themeSource() { return mock.state.mode; },
    set themeSource(mode: string) { mock.state.mode = mode; },
    get shouldUseDarkColors() { return mock.state.mode === "dark" || (mock.state.mode === "system" && mock.state.systemDark); },
    on: (_name: string, listener: () => void) => { mock.state.updated = listener; },
    removeListener: () => { mock.state.updated = () => {}; },
  },
}));
import { registerAppearanceController, resolveSkinIconPath } from "./appearance";
function windowFixture() {
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setBackgroundColor: vi.fn(),
    webContents: { mainFrame: {}, send: vi.fn() },
  });
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame, returnValue: undefined };
  return { window: window as unknown as BrowserWindow, event: event as unknown as IpcMainEvent, send: window.webContents.send, background: window.setBackgroundColor };
}
describe("native appearance controller", () => {
  let profile: string;
  let controller: Awaited<ReturnType<typeof registerAppearanceController>>;
  beforeEach(async () => {
    mock.state.systemDark = false;
    profile = await mkdtemp(join(tmpdir(), "multica-native-appearance-"));
    controller = await registerAppearanceController(profile);
  });
  afterEach(async () => { controller.dispose(); await rm(profile, { recursive: true, force: true }); });
  it("broadcasts committed skin and mode to both existing and newly attached windows", async () => {
    const a = windowFixture(); const b = windowFixture();
    controller.attachWindow(a.window); controller.attachWindow(b.window);
    await mock.handlers.get(APPEARANCE_CHANNELS.set)!(a.event, { skin: "nord", colorMode: "dark" });
    expect(a.background).toHaveBeenLastCalledWith("#26364a");
    expect(b.background).toHaveBeenLastCalledWith("#26364a");
    expect(b.send).toHaveBeenLastCalledWith(APPEARANCE_CHANNELS.changed, expect.objectContaining({ skin: "nord", colorMode: "dark", resolvedTheme: "dark" }));
    const child = windowFixture(); controller.attachWindow(child.window);
    expect(child.background).toHaveBeenLastCalledWith("#26364a");
    mock.listeners.get(APPEARANCE_CHANNELS.get)!(child.event);
    expect(child.event.returnValue).toMatchObject({ skin: "nord", colorMode: "dark" });
  });
  it("follows system changes without persisting them as an explicit choice", async () => {
    const a = windowFixture(); controller.attachWindow(a.window);
    await mock.handlers.get(APPEARANCE_CHANNELS.set)!(a.event, { skin: "paper" });
    mock.state.systemDark = true; mock.state.updated();
    expect(controller.getSnapshot()).toMatchObject({ skin: "paper", colorMode: "system", resolvedTheme: "dark" });
    expect(JSON.parse(await readFile(join(profile, "appearance-preferences.json"), "utf8"))).toEqual({ skin: "paper", colorMode: "system" });
    await mock.handlers.get(APPEARANCE_CHANNELS.set)!(a.event, { colorMode: "light" });
    mock.state.updated();
    expect(controller.getSnapshot().resolvedTheme).toBe("light");
  });
  it("rejects unknown senders, subframes and invalid patches", async () => {
    const a = windowFixture(); const foreign = windowFixture(); controller.attachWindow(a.window);
    const set = mock.handlers.get(APPEARANCE_CHANNELS.set)!;
    await expect(set(foreign.event, { skin: "paper" })).rejects.toThrow();
    await expect(set({ ...a.event, senderFrame: {} }, { skin: "paper" })).rejects.toThrow();
    await expect(set(a.event, { skin: "unknown" })).rejects.toThrow();
    expect(controller.getSnapshot().skin).toBe("prism");
  });
  it("returns migrated preferences before first renderer paint and ignores later legacy values", async () => {
    const a = windowFixture(); controller.attachWindow(a.window);
    const initialize = mock.listeners.get(APPEARANCE_CHANNELS.initialize)!;
    await initialize(a.event, "dark");
    expect(a.event.returnValue).toMatchObject({ colorMode: "dark", resolvedTheme: "dark", backgroundColor: "#0e1525" });
    await initialize(a.event, "light");
    expect(a.event.returnValue).toMatchObject({ colorMode: "dark" });
  });
  it("resolves spatial skin icons by mode and notifies host callbacks on updates", async () => {
    const resourcesDir = "/tmp/multica-resources";
    expect(resolveSkinIconPath(resourcesDir, "prism", "dark", () => true)).toBe("/tmp/multica-resources/skin-icons/prism-dark.png");
    expect(resolveSkinIconPath(resourcesDir, "prism", "light", () => false)).toBe("/tmp/multica-resources/icon.png");
    expect(resolveSkinIconPath(resourcesDir, "graphite", "dark", () => true)).toBe("/tmp/multica-resources/icon.png");

    const onAppearanceChange = vi.fn();
    const customProfile = await mkdtemp(join(tmpdir(), "multica-native-appearance-hook-"));
    const hooked = await registerAppearanceController(customProfile, { onAppearanceChange });
    try {
      expect(onAppearanceChange).toHaveBeenLastCalledWith(expect.objectContaining({ skin: "prism", resolvedTheme: "light" }));
      const win = windowFixture();
      hooked.attachWindow(win.window);
      await mock.handlers.get(APPEARANCE_CHANNELS.set)!(win.event, { skin: "nebula", colorMode: "dark" });
      expect(onAppearanceChange).toHaveBeenLastCalledWith(expect.objectContaining({ skin: "nebula", resolvedTheme: "dark" }));
    } finally {
      hooked.dispose();
      await rm(customProfile, { recursive: true, force: true });
    }
  });
});
