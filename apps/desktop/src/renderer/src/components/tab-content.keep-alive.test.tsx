import { useEffect, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Outlet, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCurrentSlug,
  getCurrentWsId,
  setCurrentWorkspace,
} from "@multica/core/platform";
import { useScrollRestorationAdapter } from "@multica/views/platform";
import { useIsTabActive } from "@/platform/tab-activity-context";

const harness = vi.hoisted(() => ({
  mounts: {} as Record<string, number>,
  activeEffects: new Set<string>(),
  keyEvents: [] as string[],
  workspaceWrites: [] as (string | null)[],
  createdRouters: [] as ReturnType<typeof createMemoryRouter>[],
}));

function TestWorkspaceLayout() {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const isTabActive = useIsTabActive();

  useEffect(() => {
    if (!isTabActive || !workspaceSlug) return;
    harness.workspaceWrites.push(workspaceSlug);
    setCurrentWorkspace(workspaceSlug, `ws-${workspaceSlug}`);
    return () => {
      if (getCurrentSlug() === workspaceSlug) {
        setCurrentWorkspace(null, null);
      }
    };
  }, [isTabActive, workspaceSlug]);

  return <Outlet />;
}

function TestPage({
  pageKey,
  pageTitle,
}: {
  pageKey: string;
  pageTitle?: string;
}) {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const [draft, setDraft] = useState("");
  const [count, setCount] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const scrollAdapter = useScrollRestorationAdapter();
  const fullKey = `${workspaceSlug}:${pageKey}`;

  // Track genuine mount count (component instance creation).
  useState(() => {
    harness.mounts[fullKey] = (harness.mounts[fullKey] ?? 0) + 1;
    return true;
  });

  // Mirror TitleSync / useDocumentTitle behavior inside kept-alive tabs.
  useEffect(() => {
    if (pageTitle) {
      document.title = pageTitle;
    }
  }, [pageTitle]);

  // Restore scroll on fresh mount (cold restore after LRU eviction).
  useEffect(() => {
    const saved = scrollAdapter?.get("main");
    if (saved && scrollerRef.current) {
      scrollerRef.current.scrollTop = saved.top;
    }
  }, [scrollAdapter]);

  // Register global keyboard listener & track active effects; `<Activity mode="hidden">`
  // must automatically tear down this effect while hidden.
  useEffect(() => {
    harness.activeEffects.add(fullKey);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "k") {
        harness.keyEvents.push(fullKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      harness.activeEffects.delete(fullKey);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [fullKey]);

  return (
    <div data-testid={`page-${pageKey}`}>
      <input
        data-testid={`input-${pageKey}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        type="button"
        data-testid={`inc-${pageKey}`}
        onClick={() => setCount((c) => c + 1)}
      >
        {count}
      </button>
      <div
        ref={scrollerRef}
        data-testid={`scroll-${pageKey}`}
        data-tab-scroll-root="main"
      />
    </div>
  );
}

function TestIssueDetailPage() {
  const { issueId } = useParams<{ issueId: string }>();
  const [draft, setDraft] = useState("");
  useEffect(() => {
    document.title = `${issueId}: Issue detail`;
  }, [issueId]);
  return (
    <div data-testid="page-issue-detail">
      <span data-testid="issue-id">{issueId}</span>
      <input
        data-testid="input-issue-detail"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
    </div>
  );
}

function TestAccountPage() {
  setCurrentWorkspace(null, null);
  return <main data-testid="account-page">Account Workbench</main>;
}

vi.mock("@/routes", () => ({
  createAppRouter: (initialUrl = "/") => {
    const router = createMemoryRouter(
      [
        { path: "/", element: null },
        { path: "/account", element: <TestAccountPage /> },
        {
          path: "/:workspaceSlug",
          element: <TestWorkspaceLayout />,
          children: [
            { path: "issues", element: <TestPage pageKey="issues" pageTitle="Issues" /> },
            { path: "issues/:issueId", element: <TestIssueDetailPage /> },
            { path: "projects", element: <TestPage pageKey="projects" pageTitle="Projects" /> },
            { path: "agents", element: <TestPage pageKey="agents" pageTitle="Agents" /> },
            { path: "chat", element: <TestPage pageKey="chat" pageTitle="Chat" /> },
            { path: "skills", element: <TestPage pageKey="skills" pageTitle="Skills" /> },
          ],
        },
      ],
      { initialEntries: [initialUrl] },
    );
    harness.createdRouters.push(router);
    return router;
  },
}));

import { TabContent } from "./tab-content";
import { getActiveTab, useTabStore } from "@/stores/tab-store";
import {
  getHotTabEntries,
  resetTabCoordinator,
} from "@/platform/tab-coordinator";

function renderTabContent() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <TabContent />
    </QueryClientProvider>,
  );
}

describe("TabContent React 19 <Activity> keep-alive", () => {
  beforeEach(() => {
    resetTabCoordinator();
    useTabStore.getState().reset();
    useTabStore.getState().setSessionOwner("https://api.example:user-1");
    setCurrentWorkspace(null, null);
    harness.mounts = {};
    harness.activeEffects.clear();
    harness.keyEvents = [];
    harness.workspaceWrites = [];
    harness.createdRouters = [];
  });

  afterEach(() => {
    cleanup();
    resetTabCoordinator();
    useTabStore.getState().reset();
    setCurrentWorkspace(null, null);
  });

  it("preserves local React state, DOM input values, and scroll position across 4 hot tabs without remounting", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    const tab1 = getActiveTab(useTabStore.getState())!.id;
    const issuesInput = screen.getByTestId("input-issues") as HTMLInputElement;
    fireEvent.change(issuesInput, { target: { value: "unsaved filter" } });
    fireEvent.click(screen.getByTestId("inc-issues"));
    const issuesScroller = screen.getByTestId("scroll-issues");
    issuesScroller.scrollTop = 320;

    // Open 3 more tabs in the same workspace (total 4 = MAX_HOT_TABS).
    let tab2!: string;
    let tab3!: string;
    let tab4!: string;
    act(() => {
      tab2 = useTabStore.getState().openTab("/acme/projects", "Projects", { activate: true });
    });
    fireEvent.change(screen.getByTestId("input-projects"), {
      target: { value: "project draft" },
    });

    act(() => {
      tab3 = useTabStore.getState().openTab("/acme/agents", "Agents", { activate: true });
    });
    fireEvent.change(screen.getByTestId("input-agents"), {
      target: { value: "agent filter" },
    });

    act(() => {
      tab4 = useTabStore.getState().openTab("/acme/chat", "Chat", { activate: true });
    });
    fireEvent.change(screen.getByTestId("input-chat"), {
      target: { value: "chat message" },
    });

    expect(getHotTabEntries()).toHaveLength(4);

    // Hidden tab hosts are visually hidden via `<Activity mode="hidden">` (`display: none !important`).
    expect(issuesInput.closest("[data-tab-host]")).toHaveStyle({ display: "none" });

    // Simulate Chromium resetting scrollTop to 0 while display:none.
    issuesScroller.scrollTop = 0;

    // Switch back to tab 1: same DOM node, preserved state/input, zero remount, scrollTop restored.
    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });
    expect(screen.getByTestId("input-issues")).toBe(issuesInput);
    expect(issuesInput.value).toBe("unsaved filter");
    expect(screen.getByTestId("inc-issues")).toHaveTextContent("1");
    expect(issuesScroller.scrollTop).toBe(320);
    expect(harness.mounts["acme:issues"]).toBe(1);

    // Switch back to tab 2, 3, 4: all preserved with mount count === 1.
    for (const [id, pageKey, expected] of [
      [tab2, "projects", "project draft"],
      [tab3, "agents", "agent filter"],
      [tab4, "chat", "chat message"],
    ] as const) {
      act(() => {
        useTabStore.getState().setActiveTab(id);
      });
      expect((screen.getByTestId(`input-${pageKey}`) as HTMLInputElement).value).toBe(
        expected,
      );
      expect(harness.mounts[`acme:${pageKey}`]).toBe(1);
    }
  });

  it("evicts the LRU tab on opening a 5th tab and restores its scroll via TabMemento on return", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    const tab1 = getActiveTab(useTabStore.getState())!.id;
    let tab2!: string;
    let tab3!: string;
    let tab4!: string;

    act(() => {
      tab2 = useTabStore.getState().openTab("/acme/projects", "Projects", { activate: true });
    });
    const projectsInput = screen.getByTestId("input-projects") as HTMLInputElement;
    fireEvent.change(projectsInput, { target: { value: "will be evicted" } });
    screen.getByTestId("scroll-projects").scrollTop = 610;

    act(() => {
      tab3 = useTabStore.getState().openTab("/acme/agents", "Agents", { activate: true });
    });
    act(() => {
      tab4 = useTabStore.getState().openTab("/acme/chat", "Chat", { activate: true });
    });

    // Revisit tab1 so tab2 becomes the LRU entry.
    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });

    const tab2Router = getHotTabEntries().find((e) => e.tabId === tab2)!.router;
    const disposeSpy = vi.spyOn(tab2Router, "dispose");

    // Open 5th tab: tab2 is evicted and unmounted, tab1/tab3/tab4 stay warm.
    act(() => {
      useTabStore.getState().openTab("/acme/skills", "Skills", { activate: true });
    });

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(getHotTabEntries()).toHaveLength(4);
    expect(getHotTabEntries().map((e) => e.tabId)).not.toContain(tab2);
    expect(getHotTabEntries().map((e) => e.tabId)).toContain(tab1);
    expect(getHotTabEntries().map((e) => e.tabId)).toContain(tab3);
    expect(getHotTabEntries().map((e) => e.tabId)).toContain(tab4);
    expect(screen.queryByTestId("page-projects")).not.toBeInTheDocument();

    // Returning to tab2 remounts it cleanly and restores its saved scrollTop (610) from TabMemento.
    act(() => {
      useTabStore.getState().setActiveTab(tab2);
    });
    expect(harness.mounts["acme:projects"]).toBe(2);
    expect((screen.getByTestId("input-projects") as HTMLInputElement).value).toBe("");
    expect(screen.getByTestId("scroll-projects").scrollTop).toBe(610);
  });

  it("runs effect cleanups on hidden tabs so they cannot intercept keyboard events or leak side effects", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    const tab1 = getActiveTab(useTabStore.getState())!.id;
    expect(Array.from(harness.activeEffects)).toEqual(["acme:issues"]);

    act(() => {
      useTabStore.getState().openTab("/acme/projects", "Projects", { activate: true });
    });

    // Hidden tab's effect is cleaned up; ONLY active tab's effect is alive.
    expect(Array.from(harness.activeEffects)).toEqual(["acme:projects"]);

    fireEvent.keyDown(window, { key: "k" });
    expect(harness.keyEvents).toEqual(["acme:projects"]);

    // Switching back re-mounts tab1's effect and tears down tab2's effect.
    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });
    expect(Array.from(harness.activeEffects)).toEqual(["acme:issues"]);

    fireEvent.keyDown(window, { key: "k" });
    expect(harness.keyEvents).toEqual(["acme:projects", "acme:issues"]);
  });

  it("destroys all workspace hot tabs immediately on switching to /account or another workspace", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    act(() => {
      useTabStore.getState().openTab("/acme/projects", "Projects", { activate: true });
    });
    expect(getHotTabEntries()).toHaveLength(2);
    expect(getCurrentSlug()).toBe("acme");

    const acmeDisposes = getHotTabEntries().map((e) => vi.spyOn(e.router, "dispose"));

    // Switch to /account: all workspace tabs destroyed, singleton strictly null, no ghost key listeners.
    act(() => {
      setCurrentWorkspace(null, null);
      useTabStore.getState().switchAccount("/account?view=current");
    });

    for (const spy of acmeDisposes) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(getHotTabEntries()).toEqual([]);
    expect(screen.getByTestId("account-page")).toBeInTheDocument();
    expect(screen.queryByTestId("page-issues")).not.toBeInTheDocument();
    expect(screen.queryByTestId("page-projects")).not.toBeInTheDocument();
    expect(getCurrentSlug()).toBeNull();
    expect(getCurrentWsId()).toBeNull();
    expect(harness.activeEffects.size).toBe(0);

    fireEvent.keyDown(window, { key: "k" });
    expect(harness.keyEvents).toEqual([]);

    // Switch to workspace beta, then switch to workspace gamma: beta hot tabs completely torn down.
    act(() => {
      useTabStore.getState().switchWorkspace("beta", "/beta/issues");
    });
    act(() => {
      useTabStore.getState().openTab("/beta/agents", "Agents", { activate: true });
    });
    expect(getHotTabEntries()).toHaveLength(2);
    const betaDisposes = getHotTabEntries().map((e) => vi.spyOn(e.router, "dispose"));

    act(() => {
      useTabStore.getState().switchWorkspace("gamma", "/gamma/issues");
    });
    for (const spy of betaDisposes) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(getHotTabEntries()).toHaveLength(1);
    expect(screen.queryByTestId("page-agents")).not.toBeInTheDocument();
    expect(getCurrentSlug()).toBe("gamma");
  });

  it("destroys closed tabs, remounts only the reloaded tab on reloadActiveTab(), and clears on logout", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    const tab1 = getActiveTab(useTabStore.getState())!.id;
    fireEvent.change(screen.getByTestId("input-issues"), {
      target: { value: "keep me" },
    });

    let tab2!: string;
    let tab3!: string;
    act(() => {
      tab2 = useTabStore.getState().openTab("/acme/projects", "Projects", { activate: true });
    });
    fireEvent.change(screen.getByTestId("input-projects"), {
      target: { value: "reset on reload" },
    });

    act(() => {
      tab3 = useTabStore.getState().openTab("/acme/agents", "Agents", { activate: true });
    });

    // Closing tab3 destroys it immediately.
    act(() => {
      useTabStore.getState().closeTab(tab3);
    });
    expect(screen.queryByTestId("page-agents")).not.toBeInTheDocument();
    expect(getHotTabEntries().map((e) => e.tabId)).toEqual([tab1, tab2]);

    // Active tab is now tab2 (MRU). Reloading it remounts ONLY tab2 (clears draft), leaving tab1 intact.
    act(() => {
      useTabStore.getState().reloadActiveTab();
    });
    expect(harness.mounts["acme:projects"]).toBe(2);
    expect((screen.getByTestId("input-projects") as HTMLInputElement).value).toBe("");

    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });
    expect(harness.mounts["acme:issues"]).toBe(1);
    expect((screen.getByTestId("input-issues") as HTMLInputElement).value).toBe(
      "keep me",
    );

    // Logout (`reset()`) immediately tears down all remaining hot tabs.
    act(() => {
      useTabStore.getState().reset();
    });
    expect(getHotTabEntries()).toEqual([]);
    expect(screen.queryByTestId("page-issues")).not.toBeInTheDocument();
    expect(screen.queryByTestId("page-projects")).not.toBeInTheDocument();
  });

  it("syncs document.title reliably across kept-alive tabs and preserves state on in-tab replace/back/forward", () => {
    useTabStore.getState().switchWorkspace("acme", "/acme/issues");
    renderTabContent();

    const tab1 = getActiveTab(useTabStore.getState())!.id;
    expect(document.title).toBe("Issues");

    // Open a tab with an empty seed title "" (matches openTab in navigation.tsx):
    // route TitleSync / useDocumentTitle must win instead of getting blanked to "".
    let tab2!: string;
    act(() => {
      tab2 = useTabStore
        .getState()
        .openTab("/acme/issues/11111111-1111-4111-8111-111111111111", "", {
          activate: true,
        });
    });
    expect(document.title).toBe("11111111-1111-4111-8111-111111111111: Issue detail");

    const detailInput = screen.getByTestId("input-issue-detail") as HTMLInputElement;
    fireEvent.change(detailInput, { target: { value: "unsent comment" } });

    // Canonical URL replace (UUID -> MUL-42) keeps the same route component mounted & preserves draft.
    act(() => {
      useTabStore
        .getState()
        .navigateActiveSession("/acme/issues/MUL-42", { replace: true });
    });
    expect(screen.getByTestId("issue-id")).toHaveTextContent("MUL-42");
    expect(screen.getByTestId("input-issue-detail")).toBe(detailInput);
    expect(detailInput.value).toBe("unsent comment");
    expect(document.title).toBe("MUL-42: Issue detail");

    // Give tab2 a shorter persisted strip label ("MUL-42"), switch away and back:
    // the page's dynamic useDocumentTitle ("MUL-42: Issue detail") must win on return.
    act(() => {
      useTabStore.getState().updateTab(tab2, { title: "MUL-42" });
    });
    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });
    expect(document.title).toBe("Issues");

    act(() => {
      useTabStore.getState().setActiveTab(tab2);
    });
    expect(document.title).toBe("MUL-42: Issue detail");
    expect((screen.getByTestId("input-issue-detail") as HTMLInputElement).value).toBe(
      "unsent comment",
    );

    // In-tab push -> back -> forward only navigates tab2, keeping tab1 untouched.
    act(() => {
      useTabStore.getState().navigateActiveSession("/acme/projects");
    });
    expect(document.title).toBe("Projects");
    act(() => {
      useTabStore.getState().goBack();
    });
    expect(document.title).toBe("MUL-42: Issue detail");
    act(() => {
      useTabStore.getState().goForward();
    });
    expect(document.title).toBe("Projects");

    // Tab1 is still warm at /acme/issues with mount count === 1.
    act(() => {
      useTabStore.getState().setActiveTab(tab1);
    });
    expect(document.title).toBe("Issues");
    expect(harness.mounts["acme:issues"]).toBe(1);
  });
});
