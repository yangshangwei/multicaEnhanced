// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { ApiClient } from "@multica/core/api";
import { createAuthStore, registerAuthStore } from "@multica/core/auth";
import { useModalStore } from "@multica/core/modals";
import { useTabStore } from "@/stores/tab-store";
import { useWindowOverlayStore } from "@/stores/window-overlay-store";
import {
  openSettingsTab,
  useOpenSettingsShortcut,
} from "./use-open-settings-shortcut";

function Probe() {
  useOpenSettingsShortcut();
  return null;
}

/** One workspace with a single issues tab open. */
function seedTabs() {
  useTabStore.setState({
    activeWorkspaceSlug: "acme",
    byWorkspace: {
      acme: {
        tabs: [
          {
            id: "t1",
            url: "/acme/issues",
            resourceKey: "/acme/issues",
            title: "",
            pinned: false,
            history: { stack: ["/acme/issues"], index: 0 },
            memento: { scroll: {}, view: {} },
          },
        ],
        activeTabId: "t1",
        recentTabIds: ["t1"],
      },
    },
  });
}

function tabUrls(): string[] {
  return useTabStore.getState().byWorkspace.acme?.tabs.map((t) => t.url) ?? [];
}

function activeTabUrl(): string | undefined {
  const group = useTabStore.getState().byWorkspace.acme;
  return group?.tabs.find((t) => t.id === group.activeTabId)?.url;
}

/** Installs a desktopAPI stub; `deliver()` plays the chord main would send. */
function stubDesktopAPI(kind: "main" | "issue") {
  let handler: (() => void) | null = null;
  const onOpenSettings = vi.fn((callback: () => void) => {
    handler = callback;
    return () => {
      handler = null;
    };
  });
  (window as unknown as { desktopAPI: Record<string, unknown> }).desktopAPI = {
    windowContext:
      kind === "main"
        ? { kind: "main" }
        : { kind: "issue", scope: "workspace", path: "/acme/issues/abc", workspaceSlug: "acme" },
    onOpenSettings,
  };
  return { onOpenSettings, deliver: () => handler?.() };
}

describe("openSettingsTab", () => {
  beforeEach(() => {
    seedTabs();
    useTabStore.setState({ activeScope: "workspace" });
    useWindowOverlayStore.setState({ overlay: null });
    useModalStore.setState({ personalSettingsRequest: null });
  });

  it("opens Settings for the active workspace and focuses it", () => {
    openSettingsTab();

    expect(tabUrls()).toEqual(["/acme/issues", "/acme/settings"]);
    expect(activeTabUrl()).toBe("/acme/settings");
    expect(useModalStore.getState().personalSettingsRequest).toBeNull();
  });

  it("reuses the Settings tab instead of stacking duplicates", () => {
    openSettingsTab();
    useTabStore.getState().setActiveTab("t1");
    openSettingsTab();

    expect(tabUrls()).toEqual(["/acme/issues", "/acme/settings"]);
    expect(activeTabUrl()).toBe("/acme/settings");
  });

  it("does nothing while a pre-workspace overlay covers the window", () => {
    useWindowOverlayStore.setState({ overlay: { type: "onboarding" } });

    openSettingsTab();

    expect(tabUrls()).toEqual(["/acme/issues"]);
    expect(useModalStore.getState().personalSettingsRequest).toBeNull();
  });

  it("opens PersonalSettingsPanel when in /account scope", () => {
    useTabStore.setState({ activeScope: "account", activeWorkspaceSlug: null });

    openSettingsTab();

    expect(useModalStore.getState().personalSettingsRequest).toMatchObject({
      section: "profile",
    });
    expect(tabUrls()).toEqual(["/acme/issues"]);
  });

  it("opens PersonalSettingsPanel when authenticated with zero workspaces", () => {
    const auth = createAuthStore({
      api: new ApiClient(""),
      storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    });
    auth.setState({ status: "authenticated", isLoading: false, user: null });
    registerAuthStore(auth);
    useTabStore.setState({ activeScope: "none", activeWorkspaceSlug: null });

    openSettingsTab();

    expect(useModalStore.getState().personalSettingsRequest).toMatchObject({
      section: "profile",
    });
  });

  it("does nothing without an active workspace when logged out", () => {
    const auth = createAuthStore({
      api: new ApiClient(""),
      storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    });
    auth.setState({ status: "unauthenticated", isLoading: false, user: null });
    registerAuthStore(auth);
    useTabStore.setState({ activeScope: "none", activeWorkspaceSlug: null });

    expect(() => openSettingsTab()).not.toThrow();
    expect(tabUrls()).toEqual(["/acme/issues"]);
    expect(useModalStore.getState().personalSettingsRequest).toBeNull();
  });
});

describe("useOpenSettingsShortcut", () => {
  beforeEach(() => {
    seedTabs();
    useWindowOverlayStore.setState({ overlay: null });
  });

  it("opens Settings when main delivers the chord", () => {
    const { deliver } = stubDesktopAPI("main");
    render(<Probe />);

    deliver();

    expect(activeTabUrl()).toBe("/acme/settings");
  });

  // Main routes the chord to the tabbed window; an issue renderer that also
  // subscribed would mark the channel ready and drain the request into a
  // window that has no tabs to open it in.
  it("does not subscribe in a dedicated issue window", () => {
    const { onOpenSettings } = stubDesktopAPI("issue");

    render(<Probe />);

    expect(onOpenSettings).not.toHaveBeenCalled();
  });
});
