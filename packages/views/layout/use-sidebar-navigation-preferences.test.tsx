import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { useSidebarPreferences } from "@multica/core/navigation";
import { useSidebarNavigationPreferences } from "./use-sidebar-navigation-preferences";

const environment = vi.hoisted(() => ({ server: "", apiReady: true }));
const auth = create<{ status: string; user: { id: string } | null }>(() => ({ status: "authenticated", user: { id: "a" } }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: Object.assign((selector: (state: ReturnType<typeof auth.getState>) => unknown) => auth(selector), { getState: () => auth.getState() }) }));
vi.mock("@multica/core/api", () => ({ getApi: () => {
  if (!environment.apiReady) throw new Error("Not initialized");
  return { getBaseUrl: () => environment.server };
} }));
const owner = '["","a"]';

beforeEach(() => {
  environment.server = "";
  environment.apiReady = true;
  auth.setState({ status: "authenticated", user: { id: "a" } });
  useSidebarPreferences.setState({ groups: { work: true, ai: false, resources: false, collaboration: false }, navigationByOwner: {} });
  localStorage.clear();
});
afterEach(cleanup);

// Pure array/owner normalization matrices live in core/navigation/sidebar-navigation.test.ts.
describe("shared sidebar navigation preference hook", () => {
  it("renders the simplified default before effects and hydrates stored choices when mounted independently", async () => {
    localStorage.setItem("multica_sidebar_preferences", JSON.stringify({ version: 0, state: { groups: { work: false }, navigationByOwner: { [owner]: { mode: "simple", pinnedEntryIds: ["myIssues"] } } } }));
    const snapshots: { mode: string; ready: boolean }[] = [];
    const { result } = renderHook(() => {
      const value = useSidebarNavigationPreferences();
      snapshots.push({ mode: value.mode, ready: value.ready });
      return value;
    });
    expect(snapshots[0]).toEqual({ mode: "simple", ready: false });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.mode).toBe("simple");
    expect(result.current.simpleModeHintSeen).toBe(false);
    expect(useSidebarPreferences.getState().groups.work).toBe(false);
  });

  it("keeps SSR on the simplified default even when another client consumer has already hydrated", () => {
    useSidebarPreferences.getState().setNavigationMode(owner, "simple");
    function Probe() { return <span>{useSidebarNavigationPreferences().mode}</span>; }
    expect(renderToString(<Probe />)).toBe("<span>simple</span>");
  });

  it("synchronizes mounted sidebar and settings consumers without overwriting in-memory choices", async () => {
    const sidebar = renderHook(useSidebarNavigationPreferences);
    await waitFor(() => expect(sidebar.result.current.ready).toBe(true));
    act(() => sidebar.result.current.setMode("simple"));
    const settings = renderHook(useSidebarNavigationPreferences);
    await waitFor(() => expect(settings.result.current.mode).toBe("simple"));
    act(() => settings.result.current.setPinnedEntryIds(["skills", "myIssues"]));
    expect(sidebar.result.current.pinnedEntryIds).toEqual(["skills", "myIssues"]);
    act(() => settings.result.current.resetPinnedEntryIds());
    expect(sidebar.result.current.pinnedEntryIds).toEqual(["chat", "myIssues", "projects", "agents", "collaboration"]);
    expect(sidebar.result.current.mode).toBe("simple");
  });

  it("selects the new owner immediately on logout, account and server changes, and restores relogin", async () => {
    const hook = renderHook(useSidebarNavigationPreferences);
    await waitFor(() => expect(hook.result.current.ready).toBe(true));
    act(() => hook.result.current.setMode("simple"));
    const staleSetMode = hook.result.current.setMode;
    act(() => auth.setState({ status: "unauthenticated", user: null }));
    expect(hook.result.current.owner).toBeNull();
    expect(hook.result.current.mode).toBe("simple");
    expect(hook.result.current.ready).toBe(false);
    act(() => { staleSetMode("full"); hook.result.current.setPinnedEntryIds([]); });
    expect(useSidebarPreferences.getState().navigationByOwner[owner]?.mode).toBe("simple");
    act(() => auth.setState({ status: "authenticated", user: { id: "b" } }));
    expect(hook.result.current.mode).toBe("simple");
    act(() => hook.result.current.setPinnedEntryIds(["usage"]));
    act(() => auth.setState({ user: { id: "a" } }));
    expect(hook.result.current.mode).toBe("simple");
    environment.server = "https://another";
    act(() => auth.setState({ status: "authenticating", user: null }));
    act(() => auth.setState({ status: "authenticated", user: { id: "a" } }));
    expect(hook.result.current.mode).toBe("simple");
    expect(hook.result.current.owner).toBe('["https://another","a"]');
    environment.server = "";
    hook.rerender();
    expect(hook.result.current.mode).toBe("simple");
  });

  it("does not write before authentication or API initialization", () => {
    environment.apiReady = false;
    const hook = renderHook(useSidebarNavigationPreferences);
    act(() => hook.result.current.setMode("simple"));
    expect(hook.result.current.ready).toBe(false);
    expect(localStorage.getItem("multica_sidebar_preferences")).toBeNull();
    environment.apiReady = true;
    act(() => auth.setState({ status: "authenticating" }));
    act(() => hook.result.current.setMode("simple"));
    expect(hook.result.current.owner).toBeNull();
    expect(localStorage.getItem("multica_sidebar_preferences")).toBeNull();
  });
});
