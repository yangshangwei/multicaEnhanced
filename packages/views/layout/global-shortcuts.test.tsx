import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  configureShortcutPlatform,
  createShortcutChord,
  useShortcutStore,
} from "@multica/core/shortcuts";
import type { Workspace } from "@multica/core/types";
import { useModalStore } from "@multica/core/modals";
import { useSearchStore } from "../search/search-store";
import { GlobalShortcuts } from "./global-shortcuts";

const state = vi.hoisted(() => ({
  toggleSidebar: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  pathname: "/acme/issues",
  searchParams: new URLSearchParams(),
  hash: "",
  activeSlug: "acme" as string | null,
  activeWsId: "10000000-0000-4000-8000-000000000001" as string | undefined,
  currentWsId: "10000000-0000-4000-8000-000000000001" as string | null,
  openCreateIssueWithPreference: vi.fn(),
  chatToggle: vi.fn(),
  floatingChatEnabled: true,
  apiClient: { getSessionScope: () => "session-1" },
  auth: {
    status: "authenticated" as "authenticated" | "unauthenticated",
    user: { id: "user-1" } as { id: string } | null,
  },
}));

vi.mock("@multica/ui/components/ui/sidebar", () => ({
  useSidebar: () => ({ toggleSidebar: state.toggleSidebar }),
}));

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspaceSlug: () => state.activeSlug,
  };
});

vi.mock("@multica/core/hooks", () => ({
  useOptionalWorkspaceId: () => state.activeWsId,
}));

vi.mock("@multica/core/platform", () => ({
  getCurrentWsId: () => state.currentWsId,
}));

vi.mock("@multica/core/api", () => ({
  getApi: () => state.apiClient,
}));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(vi.fn(), {
    getState: () => state.auth,
  }),
}));

vi.mock("@multica/core/chat", () => ({
  useChatStore: Object.assign(vi.fn(), {
    getState: () => ({
      floatingChatEnabled: state.floatingChatEnabled,
      toggle: state.chatToggle,
    }),
  }),
}));

vi.mock("@multica/core/issues/stores", () => ({
  openCreateIssueWithPreference: (data?: Record<string, unknown>) =>
    state.openCreateIssueWithPreference(data),
}));

vi.mock("../navigation", () => ({
  useNavigation: () => ({
    pathname: state.pathname,
    searchParams: state.searchParams,
    hash: state.hash,
    push: state.push,
    back: state.back,
    forward: state.forward,
  }),
  currentPath: (nav: { pathname: string; searchParams: URLSearchParams; hash?: string }) => {
    const query = nav.searchParams.toString();
    return `${nav.pathname}${query ? `?${query}` : ""}${nav.hash ?? ""}`;
  },
}));

const NAV_WORKSPACE: Workspace = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Beta",
  slug: "beta",
  description: null,
  avatar_url: null,
  issue_prefix: "BET",
  context: null,
  settings: {},
  repos: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("GlobalShortcuts", () => {
  beforeEach(() => {
    configureShortcutPlatform("macos");
    useShortcutStore.getState().resetAll();
    useSearchStore.setState({ open: false });
    useModalStore.setState({
      modal: null,
      data: null,
      workspaceIssueCreation: null,
    });
    state.toggleSidebar.mockReset();
    state.push.mockReset();
    state.back.mockReset();
    state.forward.mockReset();
    state.openCreateIssueWithPreference.mockReset();
    state.chatToggle.mockReset();
    state.pathname = "/acme/issues";
    state.searchParams = new URLSearchParams();
    state.hash = "";
    state.activeSlug = "acme";
    state.activeWsId = "10000000-0000-4000-8000-000000000001";
    state.currentWsId = "10000000-0000-4000-8000-000000000001";
    state.floatingChatEnabled = true;
    state.auth = { status: "authenticated", user: { id: "user-1" } };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    configureShortcutPlatform(null);
    useShortcutStore.getState().resetAll();
  });

  it.each([
    { secondKey: "i", expected: "/account?view=inbox&workspace=10000000-0000-4000-8000-000000000001" },
    { secondKey: "m", expected: "/acme/my-issues" },
    { secondKey: "p", expected: "/acme/projects" },
    { secondKey: "a", expected: "/acme/agents" },
    { secondKey: "k", expected: "/account?view=knowledge" },
    { secondKey: "c", expected: "/acme/chat" },
    { secondKey: "s", expected: "/acme/settings" },
    { secondKey: "l", expected: "/account?view=current" },
  ])("navigates on G + $secondKey sequence", ({ secondKey, expected }) => {
    render(<GlobalShortcuts />);
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: secondKey });
    expect(state.push).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("navigates to Issues on G + T when on another route", () => {
    state.pathname = "/acme/projects";
    render(<GlobalShortcuts />);
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "t" });
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/acme/issues");
  });

  it("ignores G + * sequences after the 800ms window expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T00:00:00Z"));
    render(<GlobalShortcuts />);

    fireEvent.keyDown(document, { key: "g" });
    vi.advanceTimersByTime(850);
    fireEvent.keyDown(document, { key: "k" });

    expect(state.push).not.toHaveBeenCalled();
  });

  it("gives priority to a user single-chord override over the default sequence", () => {
    useShortcutStore
      .getState()
      .setShortcut("goKnowledge", createShortcutChord("K", { primary: true, shift: true }));
    render(<GlobalShortcuts />);

    // Default G K is superseded by the user's single-chord override.
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "k" });
    expect(state.push).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "k", metaKey: true, shiftKey: true });
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/account?view=knowledge");
  });

  it("suppresses G + * sequences in editable targets, open Search, open Modal, or open dialog", () => {
    const { container } = render(
      <>
        <GlobalShortcuts />
        <input data-testid="text-input" />
      </>,
    );
    const input = container.querySelector("input")!;

    fireEvent.keyDown(input, { key: "g" });
    fireEvent.keyDown(input, { key: "k" });
    expect(state.push).not.toHaveBeenCalled();

    act(() => useSearchStore.setState({ open: true }));
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "k" });
    expect(state.push).not.toHaveBeenCalled();
    act(() => useSearchStore.setState({ open: false }));

    act(() => useModalStore.setState({ modal: "feedback" }));
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "k" });
    expect(state.push).not.toHaveBeenCalled();
    act(() => useModalStore.setState({ modal: null }));

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    try {
      fireEvent.keyDown(document, { key: "g" });
      fireEvent.keyDown(document, { key: "k" });
      expect(state.push).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });

  it("supports Cmd+K, Cmd+B, G+K, G+T, and safe C issue creation handoff in /account scope", () => {
    state.activeSlug = null;
    state.activeWsId = undefined;
    state.currentWsId = null;
    state.pathname = "/account";
    state.searchParams = new URLSearchParams("view=inbox");

    render(<GlobalShortcuts navigationWorkspace={NAV_WORKSPACE} />);

    // Cmd+K toggles SearchCommand in-place.
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(useSearchStore.getState().open).toBe(true);
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(useSearchStore.getState().open).toBe(false);

    // Cmd+B toggles sidebar.
    fireEvent.keyDown(document, { key: "b", metaKey: true });
    expect(state.toggleSidebar).toHaveBeenCalledOnce();

    // Cmd+J does not toggle workspace-only floating chat in /account.
    fireEvent.keyDown(document, { key: "j", metaKey: true });
    expect(state.chatToggle).not.toHaveBeenCalled();

    // G+K opens Knowledge directly.
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "k" });
    expect(state.push).toHaveBeenCalledWith("/account?view=knowledge");

    // G+T navigates to preview workspace issues.
    state.push.mockClear();
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "t" });
    expect(state.push).toHaveBeenCalledWith("/beta/issues");

    // C queues atomic WorkspaceIssueCreationIntent and navigates to target workspace.
    state.push.mockClear();
    fireEvent.keyDown(document, { key: "c" });
    expect(state.openCreateIssueWithPreference).not.toHaveBeenCalled();
    expect(useModalStore.getState().workspaceIssueCreation).toMatchObject({
      workspaceId: NAV_WORKSPACE.id,
      workspaceSlug: "beta",
      originPath: "/account?view=inbox",
      targetPath: "/beta/issues",
      userId: "user-1",
    });
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/beta/issues");
  });

  it("keeps C as a safe no-op in /account when the user has zero workspaces", () => {
    state.activeSlug = null;
    state.activeWsId = undefined;
    state.currentWsId = null;
    state.pathname = "/account";
    state.searchParams = new URLSearchParams("view=knowledge");

    render(<GlobalShortcuts navigationWorkspace={null} />);

    const event = new KeyboardEvent("keydown", { key: "c", cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(state.openCreateIssueWithPreference).not.toHaveBeenCalled();
    expect(useModalStore.getState().workspaceIssueCreation).toBeNull();
    expect(state.push).not.toHaveBeenCalled();
  });

  it("routes G + C to Chat without opening CreateIssue, while bare C still opens CreateIssue", () => {
    render(<GlobalShortcuts />);

    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "c" });
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/acme/chat");
    expect(state.openCreateIssueWithPreference).not.toHaveBeenCalled();

    state.push.mockClear();
    fireEvent.keyDown(document, { key: "c" });
    expect(state.openCreateIssueWithPreference).toHaveBeenCalledOnce();
    expect(state.push).not.toHaveBeenCalled();
  });

  it("resets cleanly on G + unknown key without swallowing unrelated keys or double-arming on G + G", () => {
    render(<GlobalShortcuts />);

    fireEvent.keyDown(document, { key: "g" });
    const unknown = new KeyboardEvent("keydown", { key: "x", cancelable: true });
    document.dispatchEvent(unknown);
    expect(unknown.defaultPrevented).toBe(false);
    expect(state.push).not.toHaveBeenCalled();

    // Pressing G then G resets instead of re-arming, so a trailing I does not navigate.
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "g" });
    fireEvent.keyDown(document, { key: "i" });
    expect(state.push).not.toHaveBeenCalled();
  });
});
