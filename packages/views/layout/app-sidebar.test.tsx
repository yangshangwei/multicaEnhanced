import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api";
import { getCurrentSlug, getCurrentWsId, setCurrentWorkspace } from "@multica/core/platform";
import { SidebarProvider, useSidebar } from "@multica/ui/components/ui/sidebar";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { useScopeHistoryStore, useSidebarPreferences } from "@multica/core/navigation";
import { createShortcutChord, getShortcutPlatform, useShortcutStore } from "@multica/core/shortcuts";
import type { Workspace } from "@multica/core/types";
import { useModalStore } from "@multica/core/modals";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores/create-mode-store";
import { AppSidebar } from "./app-sidebar";
import { renderWithI18n } from "../test/i18n";

const { authState, cachedQueries, cacheListeners, eventCallbacks, invalidateQueries, logout, queryLog, enabledQueryLog, iterationCapability, triageSettings, appForeground, chatSessions, chatStore, detail, deletePin, inboxItems, actionRequiredCount, menuState, navigation, navigationPush, notificationUnread, pins, sidebarState, summary, workspaces } = vi.hoisted(() => ({
  authState: { user: { id: "user-1", name: "Alex", email: "alex@example.test" }, status: "authenticated" },
  cachedQueries: new Map<string, unknown>(),
  cacheListeners: new Set<(event: { type: string; query: { queryKey: readonly unknown[] } }) => void>(),
  eventCallbacks: new Map<string, () => void>(),
  invalidateQueries: vi.fn(),
  logout: vi.fn(),
  queryLog: [] as string[],
  enabledQueryLog: [] as string[],
  appForeground: { current: true },
  iterationCapability: { current: { supported: true, manual: true, enabled: false } },
  triageSettings: { current: { enabled: false } },
  sidebarState: { real: false, setOpenMobile: vi.fn(), state: "expanded" as "expanded" | "collapsed", isCompact: false, hasExternalTrigger: false },
  menuState: { real: false },
  chatSessions: { current: [] as { id?: string; unread_count?: number }[] },
  chatStore: { current: { activeSessionId: null as string | null, isOpen: false } },
  detail: { current: { isPending: false, isError: false, data: null as unknown, error: null as unknown } },
  deletePin: vi.fn(),
  inboxItems: { current: [] as { id: string; read: boolean }[] },
  actionRequiredCount: { current: 0 },
  navigation: { current: { pathname: "/acme/issues", search: "" } as { pathname: string; search?: string } },
  navigationPush: vi.fn(),
  notificationUnread: { current: undefined as number | undefined },
  summary: { current: [] as { workspace_id: string; count: number }[] },
  workspaces: {
    current: [] as { id: string; name: string; slug: string; avatar_url: string | null }[],
  },
  pins: {
    current: [
      {
        id: "pin-1",
        workspace_id: "10000000-0000-4000-8000-000000000001",
        user_id: "user-1",
        item_type: "issue" as const,
        item_id: "issue-1",
        position: 0,
        created_at: "2026-05-06T00:00:00Z",
      },
    ],
  },
}));

vi.mock("@multica/core/collaboration", () => ({
  useCollaborationScope: () => ({ apiScope: "test", server: "http://127.0.0.1:8080", userId: "user-1" }),
  collaborationKeys: { notifications: () => ["collaboration", "notifications"] },
  collaborationNotificationsOptions: () => ({ queryKey: ["collaboration", "notifications"] }),
  isCollaborationScopeCurrent: () => true,
}));
vi.mock("@multica/core/realtime", () => ({
  useWSEvent: (event: string, callback: () => void) => { eventCallbacks.set(event, callback); },
  useWSReconnect: (callback: () => void) => { eventCallbacks.set("reconnect", callback); },
}));
vi.mock("../collaboration/creation-form", () => ({
  CollaborationCreationEntry: ({ sourceWorkspaceId, open, onOpenChange, onDismiss, returnFocus }: { sourceWorkspaceId?: string; open?: boolean; onOpenChange?: (open: boolean) => void; onDismiss?: () => void; returnFocus?: { current: HTMLElement | null } }) => {
    const [draft, setDraft] = useState("");
    if (!sidebarState.real) return open ? <div data-testid="collaboration-creation" data-workspace-id={sourceWorkspaceId} /> : null;
    const dismiss = () => { onOpenChange?.(false); onDismiss?.(); };
    return <Dialog open={open} onOpenChange={(next) => { if (next) onOpenChange?.(true); else dismiss(); }}><DialogContent aria-describedby={undefined} finalFocus={() => returnFocus?.current}>
      <DialogTitle>Collaboration draft</DialogTitle>
      <input aria-label="Draft title" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button type="button" onClick={dismiss}>Cancel draft</button>
      <button type="button" onClick={() => { onOpenChange?.(false); navigation.current = { pathname: "/account", search: "view=participating" }; }}>Complete draft</button>
    </DialogContent></Dialog>;
  },
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PointerSensor: vi.fn(),
  KeyboardSensor: vi.fn(),
  closestCenter: vi.fn(),
  useSensor: vi.fn(),
  useSensors: vi.fn(),
}));
vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn() }),
  verticalListSortingStrategy: vi.fn(),
  sortableKeyboardCoordinates: vi.fn(),
  arrayMove: (items: unknown[], from: number, to: number) => {
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  },
}));
vi.mock("@dnd-kit/utilities", () => ({ CSS: { Transform: { toString: () => undefined } } }));
vi.mock("@multica/ui/components/ui/sidebar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/ui/components/ui/sidebar")>();
  return {
  ...actual,
  Sidebar: (props: React.ComponentProps<typeof actual.Sidebar>) => sidebarState.real ? <actual.Sidebar {...props} /> : <>{props.children}</>,
  SidebarContent: ({ children }: { children: React.ReactNode }) => <div data-slot="sidebar-content">{children}</div>,
  SidebarFooter: ({ children }: { children: React.ReactNode }) => <div data-slot="sidebar-footer">{children}</div>,
  SidebarGroup: ({ children, ...props }: React.ComponentProps<"div">) => <div data-slot="sidebar-group" {...props}>{children}</div>,
  SidebarGroupContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SidebarGroupLabel: ({ children, render, ...props }: React.ComponentProps<"div"> & { render?: React.ReactElement<React.ComponentProps<"div">> }) => {
    if (render) return cloneElement(render, props, children);
    return <div {...props}>{children}</div>;
  },
  SidebarHeader: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SidebarMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SidebarMenuButton: ({
    children,
    isActive,
    render,
    tooltip,
    ...props
  }: React.HTMLAttributes<HTMLElement> & {
    isActive?: boolean;
    tooltip?: string;
    render?: React.ReactElement<React.HTMLAttributes<HTMLElement> & { href?: string }>;
  }) => {
    const attributes = { ...props, "data-tooltip": tooltip, "data-active": isActive ? "true" : undefined, "data-href": render?.props.href };
    return render ? cloneElement(render, attributes, children) : <button type="button" {...attributes}>{children}</button>;
  },
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SidebarRail: () => null,
  SidebarTrigger: ({ onClick, ...props }: React.ComponentProps<"button">) => <button type="button" data-slot="sidebar-trigger" {...props} onClick={(event) => {
    onClick?.(event);
    sidebarState.state = sidebarState.state === "expanded" ? "collapsed" : "expanded";
  }}>Toggle sidebar</button>,
  useSidebar: () => actual.useSidebarSafe() ?? sidebarState,
  };
});
vi.mock("@multica/ui/components/ui/dropdown-menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/ui/components/ui/dropdown-menu")>();
  const mocks = {
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children, "data-sidebar-more": more }: { children: React.ReactNode; "data-sidebar-more"?: string }) => <div data-sidebar-more={more}>{children}</div>,
  DropdownMenuGroup: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick, disabled, render, "aria-description": ariaDescription, "aria-current": current }: React.HTMLAttributes<HTMLElement> & { disabled?: boolean; render?: React.ReactElement<React.HTMLAttributes<HTMLElement>> }) => render ? cloneElement(render, { onClick, role: "menuitem", "aria-description": ariaDescription, "aria-current": current }, children) : <button type="button" onClick={onClick} disabled={disabled} aria-description={ariaDescription}>{children}</button>,
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuSeparator: () => null,
  DropdownMenuTrigger: ({ render, children, ...props }: React.ComponentProps<"button"> & { render?: React.ReactElement }) => render ? (children === undefined ? cloneElement(render, props) : cloneElement(render, props, children)) : <button type="button" {...props}>{children}</button>,
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
  };
  function choose<Props extends object>(Mock: React.ComponentType<Props>, Real: React.ComponentType<Props>) {
    function SelectedMenuPrimitive(props: Props) { return menuState.real ? <Real {...props} /> : <Mock {...props} />; }
    return SelectedMenuPrimitive;
  }
  return {
    DropdownMenu: choose(mocks.DropdownMenu, actual.DropdownMenu),
    DropdownMenuRadioGroup: choose(({children}: {children: React.ReactNode}) => <>{children}</>, actual.DropdownMenuRadioGroup),
    DropdownMenuRadioItem: choose(({children}: React.ComponentProps<typeof actual.DropdownMenuRadioItem>) => <button role="menuitemradio" aria-checked="false">{children}</button>, actual.DropdownMenuRadioItem),
    DropdownMenuContent: choose(mocks.DropdownMenuContent, actual.DropdownMenuContent),
    DropdownMenuGroup: choose(mocks.DropdownMenuGroup, actual.DropdownMenuGroup),
    DropdownMenuItem: choose(mocks.DropdownMenuItem, actual.DropdownMenuItem),
    DropdownMenuLabel: choose(mocks.DropdownMenuLabel, actual.DropdownMenuLabel),
    DropdownMenuSeparator: choose(mocks.DropdownMenuSeparator, actual.DropdownMenuSeparator),
    DropdownMenuTrigger: choose(mocks.DropdownMenuTrigger, actual.DropdownMenuTrigger),
    DropdownMenuSub: choose(mocks.DropdownMenuSub, actual.DropdownMenuSub),
    DropdownMenuSubContent: choose(mocks.DropdownMenuSubContent, actual.DropdownMenuSubContent),
    DropdownMenuSubTrigger: choose(mocks.DropdownMenuSubTrigger, actual.DropdownMenuSubTrigger),
  };
});
vi.mock("@multica/ui/components/ui/collapsible", async () => {
  const { createContext, useContext } = await import("react");
  const Context = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({ open: false, onOpenChange: (_open: boolean) => undefined });
  return {
    Collapsible: ({ children, open = false, onOpenChange = () => undefined }: { children: React.ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) => <Context.Provider value={{ open, onOpenChange }}>{children}</Context.Provider>,
    CollapsibleContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    CollapsibleTrigger: ({ children, ...props }: React.ComponentProps<"button">) => {
      const { open, onOpenChange } = useContext(Context);
      return <button type="button" {...props} aria-expanded={open} onClick={() => onOpenChange(!open)}>{children}</button>;
    },
  };
});
vi.mock("@multica/ui/components/ui/tooltip", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/ui/components/ui/tooltip")>();
  const mocks = {
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children, render, ...props }: React.ComponentProps<"button"> & { render?: React.ReactElement<React.ComponentProps<"button">> }) => render ? (children === undefined ? cloneElement(render, props) : cloneElement(render, props, children)) : <button type="button" {...props}>{children}</button>,
  };
  function choose<Props extends object>(Mock: React.ComponentType<Props>, Real: React.ComponentType<Props>) {
    function SelectedTooltipPrimitive(props: Props) { return menuState.real ? <Real {...props} /> : <Mock {...props} />; }
    return SelectedTooltipPrimitive;
  }
  return {
    Tooltip: choose(mocks.Tooltip, actual.Tooltip),
    TooltipContent: choose(mocks.TooltipContent, actual.TooltipContent),
    TooltipTrigger: choose(mocks.TooltipTrigger, actual.TooltipTrigger),
  };
});
vi.mock("../common/use-app-foreground", () => ({
  useAppForeground: () => appForeground.current,
}));
// Panel save behavior lives in personal-settings-panel.test.tsx; keep the real
// dialog focus boundary here to verify the sidebar's destination and handoff.
vi.mock("./personal-settings-panel", () => ({
  PersonalSettingsPanel: ({ section, onClose, appearanceSlot, finalFocus }: { section: string | null; onClose: () => void; appearanceSlot?: React.ReactNode; finalFocus?: () => HTMLElement | null }) => <Dialog open={section !== null} onOpenChange={(open) => { if (!open) onClose(); }}><DialogContent aria-describedby={undefined} finalFocus={finalFocus}><DialogTitle>Personal settings {section}</DialogTitle>{appearanceSlot}<button type="button" onClick={onClose}>Close personal settings</button></DialogContent></Dialog>,
}));
vi.mock("../auth", () => ({ useLogout: () => logout }));
vi.mock("../issues/components/status-icon", () => ({ StatusIcon: () => <span /> }));
vi.mock("../navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../navigation")>()),
  AppLink: ({ children, href, newTabTitle: _newTabTitle, ...props }: React.ComponentProps<"a"> & { newTabTitle?: string }) => <a href={href} {...props}>{children}</a>,
  useNavigation: () => ({ pathname: navigation.current.pathname, push: navigationPush, searchParams: new URLSearchParams(navigation.current.search ?? ""), hash: "" }),
}));
vi.mock("../projects/components/project-icon", () => ({ ProjectIcon: () => <span /> }));
vi.mock("../workspace/workspace-avatar", () => ({ WorkspaceAvatar: () => <span data-testid="workspace-avatar" /> }));
vi.mock("@multica/ui/components/common/actor-avatar", () => ({ ActorAvatar: () => <span /> }));

vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector: (state: typeof authState) => unknown) => selector(authState),
    { getState: () => authState },
  ),
}));
// Callable-store shape (selectorFn + getState) per the repo testing rules.
vi.mock("@multica/core/chat", () => ({
  useChatStore: Object.assign(
    (selector: (state: { activeSessionId: string | null; isOpen: boolean }) => unknown) =>
      selector(chatStore.current),
    { getState: () => chatStore.current },
  ),
}));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  // Spread the real module so pure helpers (resolveRouteIconName, used by the
  // nav to derive each item's icon from its href) stay intact; only the
  // workspace/context hooks below are stubbed to control routes in tests.
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useCurrentWorkspace: () => ({ id: "10000000-0000-4000-8000-000000000001", name: "Acme", slug: "acme" }),
  useWorkspacePaths: () => ({
    inbox: () => "/acme/inbox",
    chat: () => "/acme/chat",
    myIssues: () => "/acme/my-issues",
    issues: () => "/acme/issues",
    projects: () => "/acme/projects",
    autopilots: () => "/acme/autopilots",
    agents: () => "/acme/agents",
    squads: () => "/acme/squads",
    usage: () => "/acme/usage",
    runtimes: () => "/acme/runtimes",
    skills: () => "/acme/skills",
    marketplace: () => "/acme/marketplace",
    mcp: () => "/acme/mcp",
    settings: () => "/acme/settings",
    iterations: () => "/acme/iterations",
    triage: () => "/acme/triage",
    issueDetail: (id: string) => `/acme/issues/${id}`,
    projectDetail: (id: string) => `/acme/projects/${id}`,
  }),
}));
vi.mock("@multica/core/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/api")>();
  const client = new actual.ApiClient("http://127.0.0.1:8080");
  return {
    ...actual,
    api: client,
    getApi: () => client,
  };
});
vi.mock("@multica/core/inbox/queries", () => ({
  deduplicateInboxItems: (items: unknown[]) => items,
  inboxKeys: { list: () => ["inbox"], unreadSummary: () => ["inbox", "unread-summary"] },
  inboxUnreadSummaryOptions: () => ({ queryKey: ["inbox", "unread-summary"] }),
  hasOtherWorkspaceUnread: (
    entries: { workspace_id: string; count: number }[],
    currentWsId: string | null,
  ) => entries.some((s) => s.workspace_id !== currentWsId && s.count > 0),
  unreadWorkspaceIds: (entries: { workspace_id: string; count: number }[]) =>
    new Set(entries.filter((s) => s.count > 0).map((s) => s.workspace_id)),
}));
vi.mock("@multica/core/issues/queries", () => ({ issueDetailOptions: () => ({ queryKey: ["issue"] }) }));
vi.mock("@multica/core/issues/stores/create-mode-store", () => ({
  useCreateModeStore: { getState: () => ({ lastMode: "agent" }) },
  openCreateIssueWithPreference: vi.fn(),
}));
vi.mock("@multica/core/issues/stores/draft-store", () => ({ useIssueDraftStore: () => false }));
vi.mock("@multica/core/pins/mutations", () => ({ useDeletePin: () => ({ mutate: deletePin }), useReorderPins: () => ({ mutate: vi.fn() }) }));
vi.mock("@multica/core/pins/queries", () => ({ pinListOptions: () => ({ queryKey: ["pins"] }) }));
vi.mock("@multica/core/projects/queries", () => ({ projectDetailOptions: () => ({ queryKey: ["project"] }) }));
vi.mock("@multica/core/workspace/queries", () => ({
  myInvitationListOptions: () => ({ queryKey: ["invitations"] }),
  workspaceKeys: { myInvitations: () => ["invitations"] },
  workspaceListOptions: () => ({ queryKey: ["workspaces"] }),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useInfiniteQuery: () => ({ data: notificationUnread.current === undefined ? undefined : { pages: [{ unread_count: notificationUnread.current }] } }),
  useQuery: ({ queryKey, enabled }: { queryKey: readonly unknown[]; enabled?: boolean }) => {
    if (enabled !== false) enabledQueryLog.push(String(queryKey[0]));
    queryLog.push(String(queryKey[0]));
    if (queryKey[0] === "inbox-entry") {
      const wsUnread = inboxItems.current.filter((item) => !item.read).length;
      const collabUnread = notificationUnread.current ?? 0;
      return {
        data: {
          account: {
            action_required_count: actionRequiredCount.current,
            unread_count: wsUnread + collabUnread,
            all_workspaces_unread_count: wsUnread,
            all_workspaces_action_required_count: actionRequiredCount.current,
          },
          workspace: { unread_count: wsUnread },
          collaboration: { unread_count: collabUnread },
        },
      };
    }
    if (queryKey[0] === "iterations") return { data: iterationCapability.current };
    if (queryKey[0] === "triage" && queryKey[2] === "settings") return { data: triageSettings.current };
    if (queryKey[0] === "pins") return { data: pins.current };
    if (queryKey[0] === "issue") return detail.current;
    if (queryKey[0] === "inbox" && queryKey[1] === "unread-summary") return { data: summary.current };
    if (queryKey[0] === "inbox") return { data: inboxItems.current };
    if (queryKey[0] === "workspaces") return { data: workspaces.current };
    if (queryKey[0] === "chat" && queryKey[2] === "sessions") return { data: chatSessions.current };
    return { data: [] };
  },
  useQueryClient: () => ({
    fetchQuery: vi.fn(),
    invalidateQueries,
    getQueryCache: () => ({
      find: ({ queryKey }: { queryKey?: readonly unknown[] } = {}) => {
        if (!queryKey) return undefined;
        const key = JSON.stringify(queryKey);
        return cachedQueries.has(key) ? { state: { data: cachedQueries.get(key) } } : undefined;
      },
      subscribe: (listener: (event: { type: string; query: { queryKey: readonly unknown[] } }) => void) => {
        cacheListeners.add(listener);
        return () => { cacheListeners.delete(listener); };
      },
    }),
  }),
}));

beforeEach(() => {
  cachedQueries.clear();
  cacheListeners.clear();
  useModalStore.getState().close();
  vi.mocked(openCreateIssueWithPreference).mockClear();
  useSidebarPreferences.setState({ navigationByOwner: {}, groups: { work: true, ai: false, resources: false, collaboration: false } });
  useSidebarPreferences.getState().setNavigationMode(JSON.stringify(["http://127.0.0.1:8080", "user-1"]), "full");
  navigation.current = { pathname: "/acme/issues" };
  navigationPush.mockClear();
  useScopeHistoryStore.setState({ inboxOwner: null, inboxWorkspaceId: null, inboxPaths: {}, recentInboxPath: null });
  inboxItems.current = [];
  actionRequiredCount.current = 0;
  notificationUnread.current = undefined;
  sidebarState.real = false;
  sidebarState.state = "expanded";
  sidebarState.isCompact = false;
  sidebarState.hasExternalTrigger = false;
  menuState.real = false;
});

describe("collaboration draft across responsive sidebar branches", () => {
  const originalMatchMedia = window.matchMedia;
  const originalWidth = window.innerWidth;
  const listeners = new Set<{ query: string; change: (event: MediaQueryListEvent) => void }>();
  let width = 1280;
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    const max = /max-width:\s*(\d+)px/.exec(query);
    return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
  };
  const resize = (next: number) => {
    width = next;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: next, writable: true });
    act(() => {
      for (const { query, change } of listeners) change({ matches: matches(query) } as MediaQueryListEvent);
    });
  };
  function SheetControls() {
    const { openMobile, setOpenMobile } = useSidebar();
    return <><button type="button" data-slot="sidebar-trigger" onClick={() => setOpenMobile(true)}>Open navigation sheet</button>
      <output data-testid="sheet-open">{String(openMobile)}</output></>;
  }
  function shell(workspace: Workspace | null = null) {
    return <SidebarProvider><SheetControls /><AppSidebar navigationWorkspace={workspace} /></SidebarProvider>;
  }
  beforeEach(() => {
    sidebarState.real = true;
    navigation.current = { pathname: "/account" };
    listeners.clear();
    window.matchMedia = ((query: string) => ({
      get matches() { return matches(query); }, media: query, onchange: null,
      addEventListener: (_type: string, change: (event: MediaQueryListEvent) => void) => { listeners.add({ query, change }); },
      removeEventListener: (_type: string, change: (event: MediaQueryListEvent) => void) => {
        for (const entry of listeners) if (entry.query === query && entry.change === change) listeners.delete(entry);
      },
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    resize(1280);
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth, writable: true });
    listeners.clear();
  });

  it("keeps a business draft and URL while navigation mode changes", async () => {
    renderWithI18n(shell());
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    const input = await screen.findByRole("textbox", { name: "Draft title" });
    fireEvent.change(input, { target: { value: "Keep this draft across modes" } });
    act(() => useSidebarPreferences.getState().setNavigationMode(JSON.stringify(["http://127.0.0.1:8080", "user-1"]), "simple"));
    expect(screen.getByRole("textbox", { name: "Draft title" })).toBe(input);
    expect(input).toHaveValue("Keep this draft across modes");
    expect(navigationPush).not.toHaveBeenCalled();
    expect(navigation.current.pathname).toBe("/account");
    fireEvent.click(screen.getByRole("button", { name: "Cancel draft" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "More" })).toHaveFocus());
  });

  it("retains the open draft instance when resizing into a closed compact sheet and back", async () => {
    renderWithI18n(shell());
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    const input = await screen.findByRole("textbox", { name: "Draft title" });
    fireEvent.change(input, { target: { value: "Keep this draft" } });

    resize(375);
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");
    expect(screen.queryByRole("navigation", { name: "Application navigation" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Draft title" })).toBe(input);
    expect(input).toHaveValue("Keep this draft");

    resize(1280);
    expect(screen.getByRole("textbox", { name: "Draft title" })).toBe(input);
    expect(input).toHaveValue("Keep this draft");
  });

  it("retains a draft opened inside the compact sheet across both breakpoint crossings", async () => {
    resize(375);
    renderWithI18n(shell());
    fireEvent.click(screen.getByRole("button", { name: "Open navigation sheet" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start collaboration" }));
    const input = await screen.findByRole("textbox", { name: "Draft title" });
    fireEvent.change(input, { target: { value: "Started on a small screen" } });
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");

    resize(1280);
    expect(screen.getByRole("textbox", { name: "Draft title" })).toBe(input);
    expect(input).toHaveValue("Started on a small screen");
    resize(375);
    expect(screen.getByRole("textbox", { name: "Draft title" })).toBe(input);
    expect(input).toHaveValue("Started on a small screen");
  });

  it("keeps explicit cancellation and workspace-key reset after responsive preservation", async () => {
    const workspace: Workspace = { id: "10000000-0000-4000-8000-000000000002", name: "Other", slug: "other", description: null, context: null,
      settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
      created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z" };
    const view = renderWithI18n(shell(workspace));
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    const input = await screen.findByRole("textbox", { name: "Draft title" });
    fireEvent.change(input, { target: { value: "Workspace-owned draft" } });
    resize(375);
    view.rerender(shell({ ...workspace, id: "10000000-0000-4000-8000-000000000003", name: "Selected", slug: "selected" }));
    const replacement = await screen.findByRole("textbox", { name: "Draft title" });
    expect(replacement).not.toBe(input);
    expect(replacement).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Cancel draft" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Collaboration draft" })).not.toBeInTheDocument());
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("true");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start collaboration" })).toHaveFocus());
    resize(1280);
    expect(screen.queryByRole("dialog", { name: "Collaboration draft" })).not.toBeInTheDocument();
  });

  it("returns compact Escape focus to navigation but does not reopen it after completion navigates", async () => {
    resize(375);
    renderWithI18n(shell());
    fireEvent.click(screen.getByRole("button", { name: "Open navigation sheet" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start collaboration" }));
    await screen.findByRole("textbox", { name: "Draft title" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Start collaboration" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    fireEvent.click(await screen.findByRole("button", { name: "Complete draft" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Collaboration draft" })).not.toBeInTheDocument());
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Application navigation" })).not.toBeInTheDocument());
  });

  it("hands compact account-menu editing to one dialog and returns to the visible sidebar opener", async () => {
    const user = userEvent.setup();
    resize(375);
    menuState.real = true;
    renderWithI18n(shell());
    const opener = screen.getByRole("button", { name: "Open navigation sheet" });
    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    await user.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    expect(screen.getByRole("menuitemradio", { name: "Simple" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitem", { name: "Edit simple navigation" }));
    const editor = await screen.findByRole("dialog", { name: "Customize navigation" });
    await waitFor(() => expect(editor).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(opener).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hands compact account-submenu feedback to one modal and restores the shell opener", async () => {
    function FeedbackHost() {
      const modal = useModalStore((state) => state.modal);
      const data = useModalStore((state) => state.data);
      return modal === "feedback" ? <Dialog open onOpenChange={(open) => { if (!open) useModalStore.getState().close(); }}><DialogContent aria-describedby={undefined} finalFocus={() => {
        const target: unknown = typeof data?.returnFocus === "function" ? data.returnFocus() : null;
        return target instanceof HTMLElement ? target : false;
      }}><DialogTitle>Feedback handoff</DialogTitle><button type="button" onClick={() => useModalStore.getState().close()}>Close feedback handoff</button></DialogContent></Dialog> : null;
    }
    const user = userEvent.setup();
    resize(390);
    menuState.real = true;
    renderWithI18n(<>{shell()}<FeedbackHost /></>);
    const opener = screen.getByRole("button", { name: "Open navigation sheet" });
    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: "Alex" }));
    const help = await screen.findByRole("menuitem", { name: "Help and feedback" });
    act(() => help.focus());
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitem", { name: "Feedback" }));
    const feedback = await screen.findByRole("dialog", { name: "Feedback handoff" });
    await waitFor(() => expect(feedback).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Close feedback handoff" }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("hands compact personal preferences to one dialog and returns to the visible sidebar opener", async () => {
    const user = userEvent.setup();
    resize(390);
    menuState.real = true;
    renderWithI18n(shell());
    const opener = screen.getByRole("button", { name: "Open navigation sheet" });
    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: "Alex" }));
    await user.click(await screen.findByRole("menuitem", { name: "Preferences" }));
    const settings = await screen.findByRole("dialog", { name: "Personal settings preferences" });
    await waitFor(() => expect(settings).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("sheet-open")).toHaveTextContent("false");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Close personal settings" }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

});

describe("common icon navigation", () => {
  beforeEach(() => {
    sidebarState.state = "collapsed";
    detail.current = { isPending: false, isError: false, data: null, error: null };
    chatSessions.current = [];
    chatStore.current = { activeSessionId: null, isOpen: false };
    appForeground.current = true;
    summary.current = [];
    workspaces.current = [];
  });

  it("keeps common actions independent of collapsed directory preferences", () => {
    useSidebarPreferences.setState({ navigationByOwner: {}, groups: { work: false, ai: false, resources: false, collaboration: false } });
    useSidebarPreferences.getState().setNavigationMode(JSON.stringify(["http://127.0.0.1:8080", "user-1"]), "full");
    renderWithI18n(<AppSidebar />);
    for (const [name, href] of [["My Issues", "/acme/my-issues"], ["Workspace issues", "/acme/issues"], ["Projects", "/acme/projects"], ["Agents", "/acme/agents"]]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("data-tooltip", `${name} · Acme`);
    }
    expect(screen.getByRole("link", { name: "Workspace issues" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "More navigation" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand collaboration navigation" })).not.toBeInTheDocument();
    expect(useSidebarPreferences.getState().groups).toEqual({ work: false, ai: false, resources: false, collaboration: false });
    fireEvent.click(screen.getByRole("button", { name: "New Issue" }));
    expect(openCreateIssueWithPreference).toHaveBeenCalledOnce();
  });

  it("centers the Inbox icon when the sidebar is collapsed", () => {
    renderWithI18n(<AppSidebar />);

    expect(screen.getByRole("link", { name: "Inbox" })).toHaveClass("mx-auto");
  });

  it("keeps secondary native destinations and capability gates in More", () => {
    const view = renderWithI18n(<AppSidebar />);
    for (const [name, href] of [["Squads", "/acme/squads"], ["MCP", "/acme/mcp"], ["Analytics", "/acme/usage"], ["Participating", "/account?view=participating"]]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute("href", href);
    }
    expect(screen.queryByRole("menuitem", { name: "Iterations" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Triage" })).not.toBeInTheDocument();
    iterationCapability.current = { supported: true, manual: true, enabled: true };
    triageSettings.current = { enabled: true };
    view.rerender(<AppSidebar />);
    expect(screen.getByRole("menuitem", { name: "Iterations" })).toHaveAttribute("href", "/acme/iterations");
    expect(screen.getByRole("menuitem", { name: "Triage" })).toHaveAttribute("href", "/acme/triage");
    iterationCapability.current.enabled = false;
    triageSettings.current.enabled = false;
  });

  it("keeps positive chat and collaboration unread feedback with stable names", () => {
    notificationUnread.current = 3;
    chatSessions.current = [{ id: "chat-1", unread_count: 2 }];
    const view = renderWithI18n(<AppSidebar />);
    const notification = screen.getByRole("link", { name: "Inbox" });
    expect(notification).toHaveAttribute("href", "/account?view=inbox&workspace=10000000-0000-4000-8000-000000000001");
    expect(notification).toHaveAccessibleDescription("3 unread messages");
    expect(notification.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
    expect(notification.querySelector("number-flow-react")).toBeNull();
    expect(screen.getByRole("link", { name: "AI Chat" })).toHaveAccessibleDescription("Acme · 2 unread messages");
    notificationUnread.current = undefined;
    view.rerender(<AppSidebar />);
    expect(notification.querySelector('[data-inbox-badge="unread-dot"]')).toBeNull();
  });

  it("marks More when a secondary destination is current", () => {
    navigation.current = { pathname: "/acme/mcp" };
    renderWithI18n(<AppSidebar />);
    expect(screen.getByRole("button", { name: "More navigation" })).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("menuitem", { name: "MCP" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps full navigation in a compact sheet with parked collapsed desktop state", () => {
    sidebarState.isCompact = true;
    renderWithI18n(<AppSidebar />);
    expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start collaboration" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More navigation" })).not.toBeInTheDocument();
  });

  it("scrolls compact start-work actions with the directory while the footer stays reachable", () => {
    sidebarState.isCompact = true;
    renderWithI18n(<AppSidebar />);
    const create = screen.getByRole("button", { name: "New Issue" });
    const directory = screen.getByRole("button", { name: "Expand collaboration navigation" });
    const scrollport = create.closest('[data-slot="sidebar-content"]');
    expect(scrollport).not.toBeNull();
    expect(directory.closest('[data-slot="sidebar-content"]')).toBe(scrollport);
    expect(screen.getByRole("button", { name: "Alex" }).closest('[data-slot="sidebar-content"]')).toBeNull();
  });

  it("keeps account access and disabled workspace actions with no workspace", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    queryLog.length = 0;
    renderWithI18n(<AppSidebar navigationWorkspace={null} />);
    expect(screen.getByRole("button", { name: "New Issue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "AI Chat" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Participating" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Projects" })).not.toBeInTheDocument();
    expect(queryLog.every((key) => key === "workspaces" || key === "invitations" || key === "inbox-entry" || key === "personal-knowledge")).toBe(true);
  });

  it("uses the retained collaboration owner when opened from More", () => {
    const view = renderWithI18n(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    expect(screen.getByTestId("collaboration-creation")).toHaveAttribute("data-workspace-id", "10000000-0000-4000-8000-000000000001");
    sidebarState.state = "expanded";
    view.rerender(<AppSidebar />);
    expect(screen.getByTestId("collaboration-creation")).toBeInTheDocument();
  });

  it("opens resolved pin destinations with native menu navigation and Escape focus", async () => {
    menuState.real = true;
    detail.current = { isPending: false, isError: false, data: { identifier: "MUL-123", title: "Keep this pin", status: "todo" }, error: null };
    renderWithI18n(<AppSidebar />);
    const more = screen.getByRole("button", { name: "More navigation" });
    more.focus();
    await userEvent.keyboard("{Enter}");
    const pinned = await screen.findByRole("menuitem", { name: "Pinned" });
    await userEvent.hover(pinned);
    const pin = await screen.findByRole("menuitem", { name: "Keep this pin" });
    expect(pin).toHaveAttribute("href", "/acme/issues/issue-1");
    expect(pin).not.toHaveAttribute("draggable", "true");
    await userEvent.keyboard("{Escape}{Escape}");
    expect(more).toHaveFocus();
  });

  it.each([
    ["Alex", "Alex"],
    ["Toggle sidebar", "Toggle left sidebar"],
  ])("shows the %s icon name on real keyboard focus", async (action, label) => {
    menuState.real = true;
    renderWithI18n(<AppSidebar />);
    const control = screen.getByRole("button", { name: action });
    control.focus();
    await userEvent.tab({ shift: true });
    await userEvent.tab();
    expect(control).toHaveFocus();
    expect(await screen.findByText(label, { selector: '[data-slot="tooltip-content"]' })).toBeVisible();
    expect(control.querySelector("button")).toBeNull();
  });

  it.each(["collapsed", "expanded"] as const)("keeps help in the account menu without a standalone button when %s", async (state) => {
    sidebarState.state = state;
    menuState.real = true;
    renderWithI18n(<AppSidebar />);
    expect(screen.queryByRole("button", { name: "Help" })).not.toBeInTheDocument();
    const control = screen.getByRole("button", { name: "Alex" });
    control.focus();
    await userEvent.keyboard("{Enter}");
    const help = await screen.findByRole("menuitem", { name: "Help and feedback" });
    act(() => help.focus());
    await userEvent.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitem", { name: "Feedback" })).toBeVisible();
  });

  it("preserves the native sidebar trigger slot and click action through its tooltip", async () => {
    menuState.real = true;
    const view = renderWithI18n(<AppSidebar />);
    const trigger = screen.getByRole("button", { name: "Toggle sidebar" });
    expect(trigger).toHaveAttribute("data-slot", "sidebar-trigger");
    await userEvent.click(trigger);
    expect(sidebarState.state).toBe("expanded");
    view.rerender(<AppSidebar />);
    expect(screen.queryByRole("button", { name: "More navigation" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(sidebarState.state).toBe("collapsed");
  });
});

it("groups workspace actions below the workspace picker without repeating its name", () => {
  renderWithI18n(<AppSidebar />);
  const group = screen.getByRole("group", { name: "Start work" });
  const create = within(group).getByRole("button", { name: "New Issue" });
  const chat = screen.getByRole("link", { name: "AI Chat" });
  expect(create).toBeEnabled();
  expect(chat).toHaveAttribute("href", "/acme/chat");
  expect(create).toHaveAccessibleDescription("Acme");
  expect(chat).toHaveAccessibleDescription("Acme");
  expect(group).not.toHaveTextContent("Acme");
  expect(screen.queryByText("Start work", { exact: true })).not.toBeInTheDocument();
  expect(group.closest('[data-sidebar-scope="workspace"]')).not.toBeNull();
  const picker = screen.getByRole("button", { name: "Switch workspace" });
  expect(picker.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("link", { name: "Inbox" }).compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(group).queryByRole("button", { name: "Start collaboration" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "AI Chat" })).toHaveLength(1);
});

it.each(["expanded", "collapsed"] as const)("keeps picker, search and creation above the scrolling directory when %s", (state) => {
  sidebarState.state = state;
  renderWithI18n(<AppSidebar searchSlot={<button type="button">Search workspace</button>} />);
  const picker = screen.getByRole("button", { name: "Switch workspace" });
  const search = screen.getByRole("button", { name: "Search workspace" });
  const create = screen.getByRole("button", { name: "New Issue" });
  expect(picker.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(search.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const control of [picker, search, create]) expect(control.closest('[data-slot="sidebar-content"]')).toBeNull();
  expect(screen.getByRole("link", { name: "AI Chat" }).closest('[data-slot="sidebar-content"]')).not.toBeNull();
});

it("keeps search available in compact navigation after opening collaboration notifications", () => {
  sidebarState.isCompact = true;
  const view = renderWithI18n(<AppSidebar searchSlot={<button type="button">Search workspace</button>} />);
  const search = screen.getByRole("button", { name: "Search workspace" });
  expect(search.closest('[data-slot="sidebar-content"]')).toBe(screen.getByRole("button", { name: "New Issue" }).closest('[data-slot="sidebar-content"]'));
  navigation.current = { pathname: "/account", search: "view=inbox&source=collaboration" };
  view.rerender(<AppSidebar searchSlot={<button type="button">Search workspace</button>} />);
  expect(screen.queryByRole("button", { name: "Search workspace" })).not.toBeInTheDocument();
  const accountSearch = screen.getByRole("button", { name: "Search..." });
  const create = screen.getByRole("button", { name: "New Issue" });
  expect(accountSearch.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(accountSearch);
  expect(navigationPush).toHaveBeenCalledWith("/acme/issues?openSearch=true");
  expect(sidebarState.setOpenMobile).toHaveBeenCalledWith(false);
});

describe("workspace picker row", () => {
  beforeEach(() => {
    menuState.real = true;
    workspaces.current = [
      { id: "10000000-0000-4000-8000-000000000001", name: "Acme", slug: "acme", avatar_url: null },
      { id: "10000000-0000-4000-8000-000000000002", name: "Other workspace", slug: "other", avatar_url: null },
    ];
  });

  afterEach(() => { workspaces.current = []; });

  it.each([false, true])("opens one workspace menu from the name, avatar and arrow without navigating (compact: %s)", async (compact) => {
    sidebarState.isCompact = compact;
    sidebarState.state = compact ? "collapsed" : "expanded";
    const selectWorkspace = vi.fn();
    renderWithI18n(<AppSidebar onWorkspaceSelect={selectWorkspace} />);
    const picker = screen.getByRole("button", { name: "Switch workspace" });
    expect(picker).toHaveAccessibleDescription("Acme");
    expect(picker).toContainElement(screen.getByText("Acme", { exact: true }));
    expect(within(picker).getByTestId("workspace-avatar")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Acme" })).not.toBeInTheDocument();
    const arrow = picker.querySelector("svg");
    expect(arrow).not.toBeNull();
    for (const target of [within(picker).getByText("Acme", { exact: true }), within(picker).getByTestId("workspace-avatar"), arrow!]) {
      await userEvent.click(target);
      await screen.findByRole("menu");
      expect(selectWorkspace).not.toHaveBeenCalled();
      expect(navigationPush).not.toHaveBeenCalled();
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      expect(picker).toHaveFocus();
    }
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Other workspace" }));
    expect(selectWorkspace).toHaveBeenCalledExactlyOnceWith("other");
    expect(navigationPush).not.toHaveBeenCalled();
  });
});

it.each([
  { scope: "workspace", compact: false },
  { scope: "workspace", compact: true },
  { scope: "account", compact: false },
])("keeps personal navigation once alongside workspace actions in $scope scope (compact: $compact)", ({ scope, compact }) => {
  sidebarState.isCompact = compact;
  if (scope === "account") navigation.current = { pathname: "/account", search: "view=participating" };
  queryLog.length = 0;
  const workspace: Workspace = {
    id: "10000000-0000-4000-8000-000000000002", name: "Other workspace", slug: "other", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
    created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
  };
  renderWithI18n(<AppSidebar {...(scope === "account" ? { navigationWorkspace: workspace } : {})} />);
  const slug = scope === "account" ? "other" : "acme";
  for (const [name, path] of [["AI Chat", "chat"], ["My Issues", "my-issues"]]) {
    const links = screen.getAllByRole("link", { name });
    expect(links).toHaveLength(1);
    expect(links[0]!.closest('[data-slot="sidebar-content"]')).not.toBeNull();
    expect(links[0]).toHaveAttribute("href", `/${slug}/${path}`);
  }
  if (scope === "account") {
    expect(queryLog).not.toContain("chat");
    expect(queryLog).not.toContain("inbox");
    expect(queryLog).not.toContain("pins");
  }
});

it("keeps cached pinned items visible in account inbox preview without issuing workspace queries", () => {
  navigation.current = { pathname: "/account", search: "view=inbox&workspace=10000000-0000-4000-8000-000000000002" };
  queryLog.length = 0;
  enabledQueryLog.length = 0;
  const workspace: Workspace = {
    id: "10000000-0000-4000-8000-000000000002", name: "Other workspace", slug: "other", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
    created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
  };
  cachedQueries.set(JSON.stringify(["pins"]), pins.current);
  cachedQueries.set(JSON.stringify(["issue"]), { identifier: "OTHER-6", title: "[OTHER-6] Cached pinned issue", status: "in_progress" });
  renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
  const pinLink = screen.getByRole("link", { name: "[OTHER-6] Cached pinned issue" });
  expect(pinLink).toHaveAttribute("href", "/other/issues/issue-1");
  expect(screen.queryByRole("button", { name: /Reorder/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  expect(queryLog).not.toContain("pins");
  expect(queryLog).not.toContain("issue");
  expect(enabledQueryLog.every((key) => key === "workspaces" || key === "invitations" || key === "inbox-entry" || key === "personal-knowledge")).toBe(true);
});

it("reacts immediately when pins are added or removed in the cache while in account inbox preview", () => {
  const wsId = "10000000-0000-4000-8000-000000000002";
  navigation.current = { pathname: "/account", search: `view=inbox&workspace=${wsId}` };
  const workspace: Workspace = {
    id: wsId, name: "Other workspace", slug: "other", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
    created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
  };
  cachedQueries.set(JSON.stringify(["issue"]), { identifier: "OTHER-6", title: "[OTHER-6] Live pinned issue", status: "in_progress" });
  renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
  expect(screen.queryByRole("link", { name: "[OTHER-6] Live pinned issue" })).not.toBeInTheDocument();

  act(() => {
    cachedQueries.set(JSON.stringify(["pins"]), pins.current);
    for (const listener of cacheListeners) {
      listener({ type: "updated", query: { queryKey: ["pins", wsId, "user-1", "list"] } });
    }
  });

  expect(screen.getByRole("link", { name: "[OTHER-6] Live pinned issue" })).toHaveAttribute("href", "/other/issues/issue-1");

  act(() => {
    cachedQueries.set(JSON.stringify(["pins"]), []);
    for (const listener of cacheListeners) {
      listener({ type: "updated", query: { queryKey: ["pins", wsId, "user-1", "list"] } });
    }
  });

  expect(screen.queryByRole("link", { name: "[OTHER-6] Live pinned issue" })).not.toBeInTheDocument();
  expect(screen.queryByText("Pinned")).not.toBeInTheDocument();
});

it("starts collaboration independently beside its collapsed disclosure", async () => {
  renderWithI18n(<AppSidebar />);
  const disclosure = screen.getByRole("button", { name: "Expand collaboration navigation" });
  const create = screen.getByRole("button", { name: "Start collaboration" });
  expect(disclosure.parentElement).toBe(create.parentElement);
  expect(disclosure).not.toContainElement(create);
  expect(screen.getAllByText("Beta", { exact: true })).toHaveLength(1);
  create.focus();
  await userEvent.keyboard("{Enter}");
  expect(screen.getByTestId("collaboration-creation")).toHaveAttribute("data-workspace-id", "10000000-0000-4000-8000-000000000001");
  expect(disclosure).toHaveAttribute("aria-expanded", "false");
  expect(useSidebarPreferences.getState().groups.collaboration).toBe(false);
  expect(navigationPush).not.toHaveBeenCalled();
});

it("opens ordinary creation immediately in the actual workspace", () => {
  renderWithI18n(<AppSidebar />);
  fireEvent.click(within(screen.getByRole("group", { name: "Start work" })).getByRole("button", { name: "New Issue" }));
  expect(openCreateIssueWithPreference).toHaveBeenCalledOnce();
  expect(navigationPush).not.toHaveBeenCalled();
});

it("toggles collaboration from its title, Beta marker and arrow without navigating", () => {
  const { container } = renderWithI18n(<AppSidebar />);
  expect(container.querySelector('[data-href="/account?view=current"]')).not.toBeInTheDocument();
  expect(container.querySelector('[data-href="/account?view=participating"]')).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByText("Collaboration", { exact: true }));
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
  expect(container.querySelector('[data-href="/account?view=current"]')).toBeInTheDocument();
  expect(useSidebarPreferences.getState().groups.collaboration).toBe(true);
  fireEvent.click(screen.getByText("Collaboration", { exact: true }));
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelector('[data-href="/account?view=current"]')).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("button", { name: "Expand collaboration navigation" })).getByText("Beta"));
  const expanded = screen.getByRole("button", { name: "Collapse collaboration navigation" });
  expect(expanded).toHaveAttribute("aria-expanded", "true");
  const arrow = expanded.querySelector("svg");
  expect(arrow).not.toBeNull();
  fireEvent.click(arrow!);
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  expect(navigationPush).not.toHaveBeenCalled();
});

it("keeps unread feedback on one inbox link outside collaboration disclosure", () => {
  actionRequiredCount.current = 3;
  notificationUnread.current = 3;
  renderWithI18n(<AppSidebar />);
  const inbox = screen.getByRole("link", { name: "Inbox" });
  const badge = inbox.querySelector("number-flow-react");
  expect(within(inbox).getByLabelText("3 items need your action")).toBeInTheDocument();
  expect(badge?.querySelector("span")?.textContent).toBe("3");
  expect(screen.queryByRole("link", { name: "Collaboration notifications" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
});

it("describes Beta maturity on collaboration disclosure and creation", () => {
  renderWithI18n(<AppSidebar />);
  const description = "For cross-workspace collaboration. This feature is in Beta, and some functionality is still being developed.";
  for (const name of ["Expand collaboration navigation", "Start collaboration"]) {
    expect(screen.getByRole("button", { name })).toHaveAccessibleDescription(description);
  }
});

it("discloses collaboration without navigation and remembers the manual choice", async () => {
  const view = renderWithI18n(<AppSidebar />);
  screen.getByRole("button", { name: "Expand collaboration navigation" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard(" ");
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
  expect(navigationPush).not.toHaveBeenCalled();
  expect(useSidebarPreferences.getState().groups.collaboration).toBe(true);
  view.unmount();
  renderWithI18n(<AppSidebar />);
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
});

it("reveals collaboration on account routes and resets manual collapse on a new list", async () => {
  navigation.current = { pathname: "/account", search: "view=current&issue=00000000-0000-4000-8000-000000000001" };
  const view = renderWithI18n(<AppSidebar />);
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
  expect(useSidebarPreferences.getState().groups.collaboration).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Collapse collaboration navigation" }));
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  sidebarState.state = "collapsed";
  view.rerender(<AppSidebar />);
  expect(screen.queryByRole("button", { name: "Expand collaboration navigation" })).not.toBeInTheDocument();
  sidebarState.state = "expanded";
  view.rerender(<AppSidebar />);
  expect(screen.getByRole("button", { name: "Expand collaboration navigation" })).toHaveAttribute("aria-expanded", "false");
  navigation.current = { pathname: "/account", search: "view=participating&issue=00000000-0000-4000-8000-000000000001" };
  view.rerender(<AppSidebar />);
  expect(screen.getByRole("button", { name: "Collapse collaboration navigation" })).toHaveAttribute("aria-expanded", "true");
  expect(useSidebarPreferences.getState().groups.collaboration).toBe(false);
  navigation.current = { pathname: "/acme/issues" };
});

it("keeps unread feedback live without displaying unknown or zero as unread", () => {
  const view = renderWithI18n(<AppSidebar />);
  const inbox = screen.getByRole("link", { name: "Inbox" });
  expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).toBeNull();
  expect(inbox.querySelector('[data-inbox-badge="action-required"]')).toBeNull();
  notificationUnread.current = 3;
  view.rerender(<AppSidebar />);
  expect(inbox).toHaveAccessibleDescription("3 unread messages");
  expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
  notificationUnread.current = 0;
  view.rerender(<AppSidebar />);
  expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).toBeNull();
});

it("offers one fresh inbox link independently of collaboration disclosure", async () => {
  const view = renderWithI18n(<AppSidebar />);
  const link = screen.getByRole("link", { name: "Inbox" });
  expect(link).toHaveAttribute("href", "/account?view=inbox&workspace=10000000-0000-4000-8000-000000000001");
  expect(link).not.toHaveAttribute("aria-haspopup");
  await userEvent.click(screen.getByRole("button", { name: "Expand collaboration navigation" }));
  expect(screen.getAllByRole("link", { name: "Inbox" })).toHaveLength(1);
  expect(screen.queryByRole("link", { name: "Collaboration notifications" })).not.toBeInTheDocument();
  notificationUnread.current = 3;
  view.rerender(<AppSidebar />);
  expect(link).toHaveAccessibleDescription("3 unread messages");
  expect(link.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
});

it("selects Inbox for an archived collaboration message without selecting workbench lists", () => {
  notificationUnread.current = 3;
  navigation.current = { pathname: "/account", search: "view=inbox&source=collaboration&filter=archived&notification=00000000-0000-4000-8000-000000000002&issue=00000000-0000-4000-8000-000000000001" };
  const { container } = renderWithI18n(<AppSidebar navigationWorkspace={null} />);
  const link = screen.getByRole("link", { name: "Inbox" });
  expect(link).toHaveAttribute("data-active", "true");
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link).toHaveAttribute("href", "/account?view=inbox");
  const expand = screen.queryByRole("button", { name: "Expand collaboration navigation" });
  if (expand) fireEvent.click(expand);
  expect(container.querySelector('[data-href="/account?view=current"]')).not.toHaveAttribute("data-active");
  expect(container.querySelector('[data-href="/account?view=participating"]')).not.toHaveAttribute("data-active");
  expect(link).toHaveAccessibleDescription("3 unread messages");
  expect(link.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
});

it.each(["workspace", "account"])("places collaboration between AI Team and Resources & connections in %s scope", (scope) => {
  const workspace: Workspace = {
    id: "10000000-0000-4000-8000-000000000001", name: "Acme", slug: "acme", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "ACME", avatar_url: null,
    created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
  };
  if (scope === "account") navigation.current = { pathname: "/account", search: "view=participating" };
  const { container } = renderWithI18n(<AppSidebar {...(scope === "account" ? { navigationWorkspace: workspace } : {})} />);
  const expand = screen.queryByRole("button", { name: "Expand collaboration navigation" });
  if (expand) fireEvent.click(expand);
  const aiTeam = screen.getByRole("button", { name: "AI Team" });
  const collaboration = screen.getByRole("button", { name: "Collapse collaboration navigation" });
  const resources = screen.getByRole("button", { name: "Resources & connections" });
  expect(aiTeam.compareDocumentPosition(collaboration) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(collaboration.compareDocumentPosition(resources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const links = Array.from(container.querySelectorAll("[data-href]"), (link) => link.getAttribute("data-href"));
  const collaborationIndex = links.indexOf("/account?view=current");
  expect(links.slice(collaborationIndex, collaborationIndex + 2)).toEqual([
    "/account?view=current", "/account?view=participating",
  ]);
  expect(screen.getByRole("navigation", { name: "Application navigation" })).toBeInTheDocument();
});

it("keeps account navigation usable without a workspace or workspace providers", () => {
  navigation.current = { pathname: "/account", search: "view=participating" };
  queryLog.length = 0;
  eventCallbacks.clear();
  logout.mockClear();
  const { container } = renderWithI18n(<AppSidebar navigationWorkspace={null} />);
  expect(container.querySelector('[data-href="/account?view=participating"]')).toHaveAttribute("data-active", "true");
  expect(container.querySelector('[data-href="/acme/issues"]')).not.toBeInTheDocument();
  expect(screen.getByText("Choose a workspace to access its issues and resources.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New Issue" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "New Issue" })).toHaveAccessibleDescription("Open a workspace to create an issue");
  expect(screen.getByRole("button", { name: "AI Chat" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "AI Chat" })).toHaveAccessibleDescription("Choose a workspace to start AI Chat");
  expect(screen.queryByRole("link", { name: "AI Chat" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Search..." })).not.toBeInTheDocument();
  expect(queryLog.every((key) => key === "workspaces" || key === "invitations" || key === "inbox-entry" || key === "personal-knowledge")).toBe(true);
  expect(eventCallbacks.size).toBe(0);
  expect(screen.getByRole("button", { name: "Alex" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  expect(logout).toHaveBeenCalledOnce();
  navigation.current = { pathname: "/acme/issues" };
});

it("refreshes only collaboration notifications from the workspace sidebar without duplicate issue subscriptions", () => {
  navigation.current = { pathname: "/acme/issues" };
  eventCallbacks.clear();
  invalidateQueries.mockClear();
  renderWithI18n(<AppSidebar />);
  expect([...eventCallbacks.keys()]).toEqual(["collaboration:workbench_changed", "reconnect"]);
  eventCallbacks.get("collaboration:workbench_changed")!();
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["collaboration", "notifications"] }, { cancelRefetch: false });
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["inbox-entry", "test", "user-1"] }, { cancelRefetch: false });
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["inbox-actionable", "test", "user-1"] }, { cancelRefetch: false });
  expect(invalidateQueries).toHaveBeenCalledTimes(3);
});

describe("collaboration creation workspace", () => {
  const workspace: Workspace = {
    id: "10000000-0000-4000-8000-000000000002", name: "Other workspace", slug: "other", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
    created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
  };

  it("defaults to the selected sidebar workspace from account scope", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);

    expect(screen.getByRole("button", { name: "New Issue" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    expect(screen.getByTestId("collaboration-creation")).toHaveAttribute("data-workspace-id", workspace.id);
  });

  it("follows a changed sidebar workspace while staying in account scope", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    const view = renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
    const selected = { ...workspace, id: "10000000-0000-4000-8000-000000000003", name: "Selected workspace", slug: "selected" };
    view.rerender(<AppSidebar navigationWorkspace={selected} />);

    fireEvent.click(screen.getByRole("button", { name: "Start collaboration" }));
    expect(screen.getByTestId("collaboration-creation")).toHaveAttribute("data-workspace-id", selected.id);
    expect(screen.getByRole("button", { name: "New Issue" })).toBeEnabled();
  });

  it("hands search to the displayed workspace using its configured shortcut only in account scope", () => {
    const originalOverrides = useShortcutStore.getState().overrides;
    const chord = { key: "j", shiftKey: true, ...(getShortcutPlatform() === "macos" ? { metaKey: true } : { ctrlKey: true }) };
    useShortcutStore.getState().setShortcut("openSearch", createShortcutChord("J", { primary: true, shift: true }));
    try {
      navigation.current = { pathname: "/account", search: "view=inbox&source=collaboration" };
      const view = renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
      expect(screen.getByRole("button", { name: "Search..." })).toHaveAccessibleDescription("Switch to Other workspace and search");
      fireEvent.keyDown(document, { ...chord, repeat: true });
      fireEvent.keyDown(document, { ...chord, isComposing: true });
      const handled = new KeyboardEvent("keydown", { ...chord, bubbles: true, cancelable: true });
      handled.preventDefault();
      fireEvent(document, handled);
      expect(navigationPush).not.toHaveBeenCalled();

      fireEvent.keyDown(document, chord);
      expect(navigationPush).toHaveBeenCalledExactlyOnceWith("/other/issues?openSearch=true");
      navigationPush.mockClear();
      const selected = { ...workspace, id: "10000000-0000-4000-8000-000000000003", name: "Selected workspace", slug: "selected" };
      view.rerender(<AppSidebar navigationWorkspace={selected} />);
      fireEvent.keyDown(document, chord);
      expect(navigationPush).toHaveBeenCalledExactlyOnceWith("/selected/issues?openSearch=true");

      navigationPush.mockClear();
      navigation.current = { pathname: "/acme/issues" };
      view.rerender(<AppSidebar />);
      fireEvent.keyDown(document, chord);
      expect(navigationPush).not.toHaveBeenCalled();
    } finally {
      act(() => useShortcutStore.setState({ overrides: originalOverrides }));
    }
  });

  it("queues ordinary creation for the displayed workspace before navigation without preview chat reads", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    queryLog.length = 0;
    renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "New Issue" }));
    expect(navigationPush).toHaveBeenCalledExactlyOnceWith("/other/issues");
    expect(openCreateIssueWithPreference).not.toHaveBeenCalled();
    expect(useModalStore.getState().workspaceIssueCreation).toMatchObject({
      workspaceId: workspace.id, workspaceSlug: workspace.slug,
      originPath: "/account?view=participating", targetPath: "/other/issues", userId: "user-1",
    });
    expect(queryLog).not.toContain("chat");
    expect(screen.getByRole("link", { name: "AI Chat" })).toHaveAttribute("href", "/other/chat");
  });

  it("cancels a waiting create request when the committed account destination changes", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    const view = renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "New Issue" }));
    expect(useModalStore.getState().workspaceIssueCreation).not.toBeNull();
    navigation.current = { pathname: "/account", search: "view=current" };
    view.rerender(<AppSidebar navigationWorkspace={workspace} />);
    expect(useModalStore.getState().workspaceIssueCreation).toBeNull();
  });

  it("supersedes a waiting create request with an explicit AI Chat action", () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    renderWithI18n(<AppSidebar navigationWorkspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "New Issue" }));
    const chat = screen.getByRole("link", { name: "AI Chat" });
    chat.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(chat);
    expect(useModalStore.getState().workspaceIssueCreation).toBeNull();
  });
});

describe("PinRow", () => {
  beforeEach(() => {
    deletePin.mockReset();
    navigation.current.pathname = "/acme/issues";
    detail.current = { isPending: false, isError: false, data: null, error: null };
    summary.current = [];
    workspaces.current = [];
  });

  it("unpins missing details", async () => {
    detail.current = { isPending: false, isError: true, data: null, error: new ApiError("missing", 404, "Not Found") };
    render(<AppSidebar />);
    await waitFor(() => expect(deletePin).toHaveBeenCalledTimes(1));
  });

  it("ignores non-404 errors", async () => {
    detail.current = { isPending: false, isError: true, data: null, error: new ApiError("error", 500, "Server Error") };
    render(<AppSidebar />);
    await waitFor(() => expect(deletePin).not.toHaveBeenCalled());
  });

  it("renders loaded details", async () => {
    detail.current = { isPending: false, isError: false, data: { identifier: "MUL-123", title: "Keep this pin", status: "todo" }, error: null };
    render(<AppSidebar />);
    expect(await screen.findByText("Keep this pin")).toBeInTheDocument();
    expect(screen.queryByText("MUL-123 Keep this pin")).not.toBeInTheDocument();
  });

  it("retains cached pin details after a transient refresh failure", () => {
    detail.current = { isPending: false, isError: true,
      data: { identifier: "MUL-123", title: "Keep this pin", status: "todo" },
      error: new ApiError("unavailable", 503, "Service Unavailable") };
    renderWithI18n(<AppSidebar />);
    expect(screen.getByRole("link", { name: "Keep this pin" })).toBeInTheDocument();
  });

  it("offers a retry for a cold pin error and preserves the retry node while pending", () => {
    const refetch = vi.fn();
    detail.current = Object.assign({ isPending: false, isError: true, data: null,
      error: new ApiError("unavailable", 503, "Service Unavailable") },
      { refetch, isFetching: false, errorUpdatedAt: 2, dataUpdatedAt: 0 });
    const view = renderWithI18n(<AppSidebar />);
    const retry = screen.getByRole("button", { name: "Retry loading pinned item" });
    retry.focus();
    fireEvent.click(retry);
    expect(refetch).toHaveBeenCalledWith({ cancelRefetch: false });
    detail.current = Object.assign({ ...detail.current, isPending: true, isError: false },
      { isFetching: true, errorUpdatedAt: 2, dataUpdatedAt: 0 });
    view.rerender(<AppSidebar />);
    expect(screen.getByRole("button", { name: "Retry loading pinned item" })).toBe(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(retry);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404])("does not expose cached pin details after access failure %s", (status) => {
    detail.current = { isPending: false, isError: true,
      data: { identifier: "MUL-123", title: "Hidden pin", status: "todo" },
      error: new ApiError("unavailable", status, "Unavailable") };
    renderWithI18n(<AppSidebar />);
    expect(screen.queryByText("Hidden pin")).not.toBeInTheDocument();
  });

  it("does not also highlight the parent workspace nav for an active pin", async () => {
    navigation.current.pathname = "/acme/issues/issue-1";
    detail.current = {
      isPending: false,
      isError: false,
      data: { identifier: "MUL-123", title: "Keep this pin", status: "todo" },
      error: null,
    };

    const { container } = render(<AppSidebar />);

    expect((await screen.findByText("Keep this pin")).closest("a")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(container.querySelector('[data-href="/acme/issues"]')).not.toHaveAttribute("data-active");
  });
});

// On a phone the sidebar is a Sheet laid over the page, so a nav tap that
// leaves it open renders the destination underneath and reads as a dead tap.
describe("mobile sheet dismissal", () => {
  beforeEach(() => {
    sidebarState.setOpenMobile.mockClear();
    navigation.current = { pathname: "/acme/issues" };
  });

  it("dismisses the sheet once the route changes", () => {
    const { rerender } = render(<AppSidebar />);
    sidebarState.setOpenMobile.mockClear();

    navigation.current = { pathname: "/acme/inbox" };
    rerender(<AppSidebar />);

    expect(sidebarState.setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("dismisses on an account query-only view change", () => {
    navigation.current = { pathname: "/account", search: "view=current" };
    const { rerender } = render(<AppSidebar navigationWorkspace={null} />);
    sidebarState.setOpenMobile.mockClear();
    navigation.current = { pathname: "/account", search: "view=participating" };
    rerender(<AppSidebar navigationWorkspace={null} />);
    expect(sidebarState.setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("dismisses on notification filter and selection changes", () => {
    navigation.current = { pathname: "/account", search: "view=inbox&source=collaboration&filter=unread" };
    const { rerender } = render(<AppSidebar navigationWorkspace={null} />);
    sidebarState.setOpenMobile.mockClear();
    navigation.current = { pathname: "/account", search: "view=inbox&source=collaboration&filter=all" };
    rerender(<AppSidebar navigationWorkspace={null} />);
    expect(sidebarState.setOpenMobile).toHaveBeenCalledExactlyOnceWith(false);
    sidebarState.setOpenMobile.mockClear();
    navigation.current.search += "&notification=00000000-0000-4000-8000-000000000002";
    rerender(<AppSidebar navigationWorkspace={null} />);
    expect(sidebarState.setOpenMobile).toHaveBeenCalledExactlyOnceWith(false);
  });

  // Closing on `pathname` rather than per-link keeps every route out of the
  // sidebar covered at once — nav groups, pins, and the switcher's own push.
  it("does not re-dismiss while the route holds still", () => {
    const { rerender } = render(<AppSidebar />);
    sidebarState.setOpenMobile.mockClear();

    rerender(<AppSidebar />);

    expect(sidebarState.setOpenMobile).not.toHaveBeenCalled();
  });
});

describe("workspace-switcher unread dot", () => {
  beforeEach(() => {
    summary.current = [];
    workspaces.current = [];
  });

  // The aggregate switcher dot is the only `.ring-sidebar` span in the tree
  // (DraftDot is null when there's no draft, and there are no invitations).
  const dot = (container: HTMLElement) => container.querySelector("span.bg-brand.ring-sidebar");

  it("shows a dot when another workspace has unread inbox items", () => {
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000002", count: 3 }];
    const { container } = render(<AppSidebar />);
    expect(dot(container)).not.toBeNull();
  });

  it("does not show a dot when only the active workspace has unread", () => {
    // Active workspace is 10000000-0000-4000-8000-000000000001 (see useCurrentWorkspace mock).
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000001", count: 3 }];
    const { container } = render(<AppSidebar />);
    expect(dot(container)).toBeNull();
  });

  it("does not show a dot when no workspace has unread", () => {
    summary.current = [];
    const { container } = render(<AppSidebar />);
    expect(dot(container)).toBeNull();
  });
});

describe("workspace-switcher dropdown per-workspace unread count", () => {
  beforeEach(() => {
    summary.current = [];
    // Active workspace is 10000000-0000-4000-8000-000000000001 (see useCurrentWorkspace mock); "Other" is 10000000-0000-4000-8000-000000000002.
    workspaces.current = [
      { id: "10000000-0000-4000-8000-000000000001", name: "Active WS", slug: "active", avatar_url: null },
      { id: "10000000-0000-4000-8000-000000000002", name: "Other WS", slug: "other", avatar_url: null },
    ];
  });

  const rowBadge = (name: string) =>
    screen.getByText(name).nextElementSibling?.matches("number-flow-react")
      ? (screen.getByText(name).nextElementSibling as HTMLElement & { animated?: boolean })
      : null;

  it("shows the unread count for the specific other workspace that has unread", () => {
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000002", count: 3 }];
    render(<AppSidebar />);
    const otherBadge = rowBadge("Other WS");
    expect(otherBadge).not.toBeNull();
    expect(otherBadge?.querySelector("span")?.textContent).toBe("3");
    expect(otherBadge?.animated).toBe(false);
    expect(rowBadge("Active WS")).toBeNull();
  });

  it("caps other-workspace unread counts at 99+", () => {
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000002", count: 120 }];
    render(<AppSidebar />);
    const otherBadge = rowBadge("Other WS");
    expect(otherBadge?.querySelector("span")?.textContent).toBe("99+");
    expect(otherBadge?.getAttribute("aria-label")).toBe("120");
  });

  it("does not show an unread count for a workspace whose unread count is zero", () => {
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000002", count: 0 }];
    render(<AppSidebar />);
    expect(rowBadge("Other WS")).toBeNull();
  });

  it("never shows an unread count on the active workspace row even when it has unread", () => {
    summary.current = [{ workspace_id: "10000000-0000-4000-8000-000000000001", count: 5 }];
    render(<AppSidebar />);
    expect(rowBadge("Active WS")).toBeNull();
  });
});

describe("start-work navigation — AI Chat", () => {
  beforeEach(() => {
    chatSessions.current = [];
    inboxItems.current = [];
    navigation.current = { pathname: "/acme/issues" };
    chatStore.current = { activeSessionId: null, isOpen: false };
    appForeground.current = true;
  });

  // The mocked SidebarMenuButton exposes the AppLink target as `data-href`
  // and renders the label + badge as its children.
  const chatNav = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-href="/acme/chat"]');
  const chatBadge = (container: HTMLElement) =>
    chatNav(container)?.querySelector("number-flow-react") ?? null;

  it("keeps persistent Inbox and Chat counters static", () => {
    actionRequiredCount.current = 3;
    inboxItems.current = [{ id: "inbox-1", read: false }];
    notificationUnread.current = 2;
    chatSessions.current = [{ id: "chat-1", unread_count: 2 }];
    const { container } = render(<AppSidebar />);
    const inbox = screen.getByRole("link", { name: "Inbox" });
    const inboxBadge = inbox.querySelector("number-flow-react") as (HTMLElement & { animated?: boolean }) | null;
    const currentChatBadge = chatBadge(container) as (HTMLElement & { animated?: boolean }) | null;

    expect(inboxBadge).not.toBeNull();
    expect(inboxBadge?.querySelector("span")?.textContent).toBe("3");
    expect(inboxBadge?.animated).toBe(false);
    expect(currentChatBadge?.animated).toBe(false);
  });

  it("renders Option A Inbox badge states across expanded and collapsed sidebar modes", () => {
    // 1. action_required_count > 0 -> emphasized numeric badge
    actionRequiredCount.current = 2;
    notificationUnread.current = 5;
    const view = renderWithI18n(<AppSidebar />);
    let inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.querySelector('[data-inbox-badge="action-required"]')).not.toBeNull();
    expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).toBeNull();
    expect(inbox.querySelector("number-flow-react")?.querySelector("span")?.textContent).toBe("2");

    // 2. action_required_count === 0 && unread_count > 0 -> subtle dot only (expanded & collapsed)
    actionRequiredCount.current = 0;
    notificationUnread.current = 4;
    view.rerender(<AppSidebar />);
    inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.querySelector('[data-inbox-badge="action-required"]')).toBeNull();
    expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
    expect(inbox.querySelector("number-flow-react")).toBeNull();
    expect(inbox).toHaveAccessibleDescription("4 unread messages");

    sidebarState.state = "collapsed";
    view.rerender(<AppSidebar />);
    inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).not.toBeNull();
    expect(inbox.querySelector("number-flow-react")).toBeNull();

    // 3. both 0 -> neither number nor dot
    notificationUnread.current = 0;
    view.rerender(<AppSidebar />);
    inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.querySelector('[data-inbox-badge="action-required"]')).toBeNull();
    expect(inbox.querySelector('[data-inbox-badge="unread-dot"]')).toBeNull();
  });

  it("renders compact pill geometry without static NumberFlow scroll-mask inflation", () => {
    actionRequiredCount.current = 7;
    const view = renderWithI18n(<AppSidebar />);
    let inbox = screen.getByRole("link", { name: "Inbox" });
    let badge = inbox.querySelector('[data-inbox-badge="action-required"]');
    const counter = inbox.querySelector("number-flow-react");

    expect(badge).toHaveAttribute("data-sidebar-count-badge", "expanded");
    expect(badge?.className).toContain("h-5");
    expect(badge?.className).toContain("min-w-5");
    expect(badge?.className).toContain("rounded-full");
    expect(badge?.className).toContain("group-data-active/menu-button:bg-surface");
    expect(counter?.className).toContain("[--number-flow-mask-height:0px]");
    expect(counter?.className).toContain("[--number-flow-mask-width:0px]");
    expect(counter?.className).toContain("leading-none");

    sidebarState.state = "collapsed";
    view.rerender(<AppSidebar />);
    inbox = screen.getByRole("link", { name: "Inbox" });
    badge = inbox.querySelector('[data-inbox-badge="action-required"]');
    expect(badge).toHaveAttribute("data-sidebar-count-badge", "collapsed");
    expect(badge?.className).toContain("h-4");
    expect(badge?.className).toContain("min-w-4");
    expect(badge?.className).toContain("rounded-full");
  });

  it("renders a Chat nav link to the workspace chat route", () => {
    const { container } = render(<AppSidebar />);
    expect(chatNav(container)).not.toBeNull();
  });

  it("badges the Chat nav with the summed unread_count of chat sessions", () => {
    chatSessions.current = [{ id: "a", unread_count: 3 }, { id: "b", unread_count: 2 }, { id: "c", unread_count: 0 }];
    const { container } = renderWithI18n(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "5");
    expect(chatNav(container)).toHaveAccessibleName("AI Chat");
    expect(chatNav(container)).toHaveAccessibleDescription("Acme · 5 unread messages");
  });

  it("announces a singular unread message while retaining the AI Chat action name", () => {
    chatSessions.current = [{ id: "a", unread_count: 1 }];
    renderWithI18n(<AppSidebar />);
    expect(screen.getByRole("link", { name: "AI Chat" })).toHaveAccessibleDescription("Acme · 1 unread message");
  });

  it("announces unread messages in Chinese without changing the action name", () => {
    chatSessions.current = [{ id: "a", unread_count: 5 }];
    renderWithI18n(<AppSidebar />, { locale: "zh-Hans" });
    expect(screen.getByRole("link", { name: "AI 对话" })).toHaveAccessibleDescription("Acme · 5 条未读消息");
  });

  it("shows no Chat unread badge when every session is read", () => {
    chatSessions.current = [{ id: "a", unread_count: 0 }, { id: "b" }];
    const { container } = renderWithI18n(<AppSidebar />);
    expect(chatBadge(container)).toBeNull();
    expect(chatNav(container)).toHaveAccessibleDescription("Acme");
  });

  it("excludes the session being viewed on the chat page from the badge", () => {
    // The thread list zeroes the open session's row badge; the aggregate
    // must follow, or a reply landing in the open conversation flashes a
    // count with no matching row.
    chatSessions.current = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    navigation.current = { pathname: "/acme/chat" };
    chatStore.current = { activeSessionId: "a", isOpen: false };
    const { container } = render(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "3");
  });

  it("excludes the viewed session when the floating chat window is open off-route", () => {
    chatSessions.current = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    navigation.current = { pathname: "/acme/issues" };
    chatStore.current = { activeSessionId: "a", isOpen: true };
    const { container } = render(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "3");
  });

  it("still counts a remembered selection when no chat surface is showing it", () => {
    // activeSessionId persists after the chat page closes; with both
    // surfaces closed nothing will auto mark-read, so the badge must count.
    chatSessions.current = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    navigation.current = { pathname: "/acme/issues" };
    chatStore.current = { activeSessionId: "a", isOpen: false };
    const { container } = render(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "5");
  });

  it("counts the active session while the floating window is open but the app is backgrounded", () => {
    // A reply landing while the app is not in the foreground is NOT auto
    // marked-read (MUL-4485), so its unread must still badge — otherwise the
    // notification is silently eaten while the user is away.
    chatSessions.current = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    navigation.current = { pathname: "/acme/issues" };
    chatStore.current = { activeSessionId: "a", isOpen: true };
    appForeground.current = false;
    const { container } = render(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "5");
  });

  it("counts the active session on the chat route while the app is backgrounded", () => {
    chatSessions.current = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    navigation.current = { pathname: "/acme/chat" };
    chatStore.current = { activeSessionId: "a", isOpen: false };
    appForeground.current = false;
    const { container } = render(<AppSidebar />);
    expect(chatBadge(container)).toHaveAttribute("aria-label", "5");
  });
});

// The sections and their order ARE the sidebar's information architecture:
// personal → pinned → Work → AI Team → Collaboration → Resources, with Analytics and Settings in the
// footer. The SidebarGroup primitives are mocked to fragments here, so document
// order of the rendered links is what proves group membership. The group *labels*
// are not asserted: `t($ => $.sidebar.work_group)` is typechecked against
// locales/en/layout.json by i18n/resources-types.ts, and locales/parity.test.ts
// covers the other three bundles — this suite never initialises i18next.
describe("nav structure", () => {
  function navHrefs(container: HTMLElement) {
    return Array.from(container.querySelectorAll("[data-href]")).map((el) =>
      el.getAttribute("data-href"),
    );
  }

  beforeEach(() => {
    navigation.current = { pathname: "/acme/issues" };
    // data: null hides the default pin, leaving only the nav rows.
    detail.current = { isPending: false, isError: false, data: null, error: null };
    inboxItems.current = [];
    chatSessions.current = [];
    chatStore.current = { activeSessionId: null, isOpen: false };
    summary.current = [];
    workspaces.current = [];
  });

  it.each([
    ["/acme/issues", "page"],
    ["/acme/issues/issue-2", "location"],
    ["/acme/projects", null],
  ])("announces the workspace navigation state for %s", (pathname, current) => {
    navigation.current = { pathname };
    const { container } = render(<AppSidebar />);
    const row = container.querySelector('[data-href="/acme/issues"]');
    expect(row?.getAttribute("aria-current")).toBe(current);
  });

  it("renders every section in order", () => {
    const { container } = render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand collaboration navigation" }));
    expect(navHrefs(container)).toEqual([
      "/account?view=inbox&workspace=10000000-0000-4000-8000-000000000001",
      "/account?view=knowledge",
      // workspace actions
      "/acme/chat",
      // personal
      "/acme/my-issues",
      // Work
      "/acme/issues",
      "/acme/projects",
      // AI Team
      "/acme/agents",
      "/acme/squads",
      "/acme/autopilots",
      // account collaboration
      "/account?view=current",
      "/account?view=participating",
      // Resources & connections
      "/acme/skills",
      "/acme/mcp",
      "/acme/runtimes",
      "/acme/marketplace",
      // footer
      "/acme/usage",
      "/acme/settings",
    ]);
  });

  // Analytics and Settings belong to SidebarFooter, not SidebarContent: the
  // footer sits outside the scroll area, so no number of pins can push Settings
  // out of reach. SidebarFooter is a fragment here, so the evidence is that both
  // rows precede the footer's own account row in document order.
  it("puts Analytics and Settings in the footer, above the account row", () => {
    const { container } = render(<AppSidebar />);
    const footerRow = container.querySelector("[data-testid='sidebar-footer-row']");
    expect(footerRow).not.toBeNull();

    for (const href of ["/acme/usage", "/acme/settings"]) {
      const row = container.querySelector(`[data-href="${href}"]`);
      expect(row, href).not.toBeNull();
      expect(
        row!.compareDocumentPosition(footerRow!) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${href} should render before the footer account row`,
      ).toBeTruthy();
    }
  });

  it("places Settings beside the account trigger in expanded simple mode while keeping collapsed mode stacked", () => {
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    useSidebarPreferences.getState().setNavigationMode(owner, "simple");
    navigation.current = { pathname: "/acme/settings/general" };

    const { container, rerender } = renderWithI18n(<AppSidebar />);
    const footerRow = container.querySelector<HTMLElement>("[data-testid='sidebar-footer-row']");
    expect(footerRow).not.toBeNull();
    expect(container.querySelector('[data-href="/acme/usage"]')).toBeNull();

    const accountButton = within(footerRow!).getByRole("button", { name: "Alex" });
    expect(accountButton).not.toHaveClass("ml-auto");

    const settingsLink = within(footerRow!).getByRole("link", { name: "Settings" });
    expect(settingsLink).toHaveAttribute("href", "/acme/settings");
    expect(settingsLink).toHaveAttribute("data-sidebar", "menu-button");
    expect(settingsLink).toHaveAttribute("data-active", "true");
    expect(settingsLink).toHaveAttribute("aria-current", "location");
    expect(
      accountButton.compareDocumentPosition(settingsLink) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    sidebarState.state = "collapsed";
    sidebarState.isCompact = false;
    rerender(<AppSidebar />);
    const collapsedFooterRow = container.querySelector<HTMLElement>("[data-testid='sidebar-footer-row']");
    const collapsedSettings = container.querySelector('[data-href="/acme/settings"]');
    expect(collapsedFooterRow).not.toBeNull();
    expect(collapsedSettings).not.toBeNull();
    expect(collapsedFooterRow!.contains(collapsedSettings)).toBe(false);
    expect(
      collapsedSettings!.compareDocumentPosition(collapsedFooterRow!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ["/acme/settings/general", "/acme/settings"],
    ["/acme/mcp", "/acme/mcp"],
    ["/acme/marketplace", "/acme/marketplace"],
  ])("highlights only the current navigation entry for %s", (pathname, href) => {
    navigation.current = { pathname };
    const { container } = render(<AppSidebar />);
    const activeItems = container.querySelectorAll('[data-href][data-active="true"]');
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0]).toHaveAttribute("data-href", href);
  });
});

// Build info rides inside the account menu's help submenu, beside the server
// version. Its rendering contract is covered in sidebar-account-menu.test.tsx.
describe("version slot", () => {
  it("forwards the platform's build info to the account help submenu", async () => {
    menuState.real = true;
    renderWithI18n(<AppSidebar versionSlot={<span>v0.4.40</span>} />);
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Help and feedback" }));
    expect(await screen.findByText("v0.4.40")).toBeVisible();
  });

  it("leaves the account help submenu without desktop build info on web", async () => {
    menuState.real = true;
    renderWithI18n(<AppSidebar />);
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Help and feedback" }));
    expect(await screen.findByRole("menuitem", { name: "Feedback" })).toBeVisible();
    expect(screen.queryByText("v0.4.40")).not.toBeInTheDocument();
  });
});

it.each([
  { supported: true, manual: true, enabled: true, visible: true },
  { supported: true, manual: true, enabled: false, visible: false },
  { supported: true, manual: false, enabled: true, visible: false },
  { supported: false, manual: true, enabled: true, visible: false },
])("shows daily iteration navigation only when confirmed usable: %j", ({ visible, ...capability }) => {
  iterationCapability.current = capability;
  const { container } = render(<AppSidebar />);
  expect(!!container.querySelector('[data-href="/acme/iterations"]')).toBe(visible);
});

// Triage is a low-frequency destination, so it closes the Work group after the
// daily issues / projects / iterations rows.
it("lists triage last in the work group", () => {
  iterationCapability.current = { supported: true, manual: true, enabled: true };
  triageSettings.current = { enabled: true };
  const workHrefs = ["/acme/issues", "/acme/projects", "/acme/iterations", "/acme/triage"];
  const { container } = render(<AppSidebar />);
  const rendered = Array.from(container.querySelectorAll("[data-href]"), (link) => link.getAttribute("data-href"));
  expect(rendered.filter((href) => workHrefs.includes(href ?? ""))).toEqual(workHrefs);
});

it("does not render a collaboration resume shortcut in full or simple navigation", async () => {
  menuState.real = true;
  sidebarState.state = "expanded";
  const view = renderWithI18n(<AppSidebar />);
  fireEvent.click(screen.getByRole("button", { name: "Expand collaboration navigation" }));
  expect(screen.queryByRole("button", { name: "Resume last view" })).not.toBeInTheDocument();

  const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
  act(() => useSidebarPreferences.getState().setNavigationMode(owner, "simple"));
  fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "More" }));
  await screen.findByRole("textbox", { name: "Search features" });
  expect(screen.queryByRole("button", { name: "Resume last view" })).not.toBeInTheDocument();
  view.unmount();

  navigation.current = { pathname: "/account", search: "?view=participating" };
  act(() => useSidebarPreferences.getState().setNavigationMode(owner, "full"));
  renderWithI18n(<AppSidebar />, { locale: "zh-Hans" });
  expect(screen.queryByRole("button", { name: "恢复上次浏览" })).not.toBeInTheDocument();
});

// Core normalization/owner matrices live in core/navigation/sidebar-navigation.test.ts.
describe("simple navigation presentation", () => {
  beforeEach(() => { menuState.real = true; });
  it("defaults new users to simple mode and shows the More hint once", async () => {
    const user = userEvent.setup();
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    useSidebarPreferences.setState({ navigationByOwner: {} });
    const view = renderWithI18n(<AppSidebar />);
    const more = screen.getByRole("button", { name: "More" });

    await user.click(more);
    expect(await screen.findByText("Need the full navigation?")).toBeVisible();
    expect(useSidebarPreferences.getState().navigationByOwner[owner]).toMatchObject({ mode: "simple", simpleModeHintSeen: true });
    await user.click(screen.getByRole("button", { name: "Dismiss navigation mode suggestion" }));
    expect(screen.queryByText("Need the full navigation?")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(more);
    expect(screen.queryByText("Need the full navigation?")).not.toBeInTheDocument();
    view.unmount();
  });

  it("does not repeat the hint after switching to full and later returning to simple", async () => {
    const user = userEvent.setup();
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    useSidebarPreferences.setState({ navigationByOwner: {} });
    renderWithI18n(<AppSidebar />);
    await user.click(screen.getByRole("button", { name: "More" }));
    await screen.findByText("Need the full navigation?");
    await user.click(screen.getByRole("button", { name: "Switch to full mode" }));
    await waitFor(() => expect(useSidebarPreferences.getState().navigationByOwner[owner]).toMatchObject({ mode: "full", simpleModeHintSeen: true }));
    act(() => useSidebarPreferences.getState().setNavigationMode(owner, "simple"));
    await user.click(await screen.findByRole("button", { name: "More" }));
    await screen.findByRole("textbox", { name: "Search features" });
    expect(screen.queryByText("Need the full navigation?")).not.toBeInTheDocument();
  });

  it("pins and unpins favorites in More without closing discovery or navigating", async () => {
    const user = userEvent.setup();
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    useSidebarPreferences.getState().setNavigationMode(owner, "simple");
    useSidebarPreferences.getState().setPinnedNavigation(owner, ["myIssues", "projects"]);
    const view = renderWithI18n(<AppSidebar />);
    const nav = screen.getByRole("navigation");
    await user.click(within(nav).getByRole("button", { name: "More" }));
    const input = await screen.findByRole("textbox", { name: "Search features" });
    const required = screen.getByRole("button", { name: "My Issues: Always shown" });
    expect(required).toBeDisabled();
    expect(required).toHaveAttribute("aria-pressed", "true");
    await user.type(input, "skills");
    await user.click(screen.getByRole("button", { name: "Pin Skills to favorites" }));
    expect(input).toHaveValue("skills");
    expect(within(nav).getByRole("link", { name: "Skills" })).toBeVisible();
    expect(useSidebarPreferences.getState().navigationByOwner[owner]?.pinnedEntryIds).toEqual(["myIssues", "projects", "skills"]);
    await user.click(screen.getByRole("button", { name: "Unpin Skills from favorites" }));
    expect(within(nav).queryByRole("link", { name: "Skills" })).not.toBeInTheDocument();
    expect(input).toHaveValue("skills");
    expect(navigationPush).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Pin Skills to favorites" }));
    await user.keyboard("{Escape}");
    view.unmount();
    renderWithI18n(<AppSidebar />);
    expect(within(screen.getByRole("navigation")).getByRole("link", { name: "Skills" })).toBeVisible();
  });
  it("switches without navigation, preserves full groups, and keeps separate reminders", async () => {
    notificationUnread.current = 3;
    inboxItems.current = [{id:"unread",read:false}];
    renderWithI18n(<AppSidebar />);
    const before = useSidebarPreferences.getState().groups;
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    await userEvent.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("link", {name:"My Issues"})).toBeInTheDocument();
    expect(screen.queryByRole("link", {name:"Workspace issues"})).not.toBeInTheDocument();
    const inbox = screen.getByRole("link", {name:/^Inbox/});
    expect(screen.getAllByRole("link", { name: "Inbox" })).toHaveLength(1);
    expect(inbox.compareDocumentPosition(screen.getByText("Favorites")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", {name:"More"})).toHaveAttribute("aria-current","location");
    expect(navigationPush).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Full" }));
    await userEvent.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("link", {name:"Workspace issues"})).toBeInTheDocument();
    expect(useSidebarPreferences.getState().groups).toEqual(before);
  });
  it("finds Chinese navigation entries using stable English module names", async () => {
    renderWithI18n(<AppSidebar />, { locale: "zh-Hans" });
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    act(() => useSidebarPreferences.getState().setNavigationMode(owner, "simple"));
    const nav = screen.getByRole("navigation");
    fireEvent.click(within(nav).getByRole("button", { name: "更多功能" }));
    const input = await screen.findByRole("textbox", { name: "搜索功能" });
    fireEvent.change(input, { target: { value: "analytics" } });
    expect(screen.getByRole("link", { name: "统计" })).toHaveAttribute("href", "/acme/usage");
    fireEvent.change(input, { target: { value: "my issues" } });
    const panel = input.closest('[data-slot="popover-content"]')!;
    expect(within(panel as HTMLElement).getByRole("link", { name: "我的任务" })).toHaveAttribute("href", "/acme/my-issues");
  });

  it.each([false, true])("keeps simple account discovery and editing free of workspace requests (preview: %s)", async (preview) => {
    const workspace: Workspace = {
      id: "10000000-0000-4000-8000-000000000002", name: "Other workspace", slug: "other", description: null, context: null,
      settings: {}, repos: [], issue_prefix: "OTHER", avatar_url: null,
      created_at: "2026-11-22T00:00:00Z", updated_at: "2026-11-22T00:00:00Z",
    };
    navigation.current = { pathname: "/account", search: "view=participating" };
    setCurrentWorkspace(null, null);
    enabledQueryLog.length = 0;
    renderWithI18n(<AppSidebar navigationWorkspace={preview ? workspace : null} />);
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    await userEvent.keyboard("{Escape}{Escape}");
    const more = screen.getByRole("button", { name: "More" });
    const inbox = screen.getByRole("link", { name: "Inbox" });
    expect(inbox.compareDocumentPosition(screen.getByText("Favorites")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Inbox" })).toHaveLength(1);
    fireEvent.click(more);
    await screen.findByRole("textbox", { name: "Search features" });
    expect(screen.getByRole("link", { name: "Participating" })).toHaveAttribute("aria-current", "page");
    if (preview) expect(screen.getByRole("link", { name: "Issues" })).toHaveAttribute("href", "/other/issues");
    else expect(screen.queryByRole("link", { name: "Issues" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Search features" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit simple navigation" }));
    const dialog = await screen.findByRole("dialog", { name: "Customize navigation" });
    expect(within(dialog).getByRole("checkbox", { name: /^My Issues/ })).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).getByRole("checkbox", { name: /^Collaboration$/ })).toBeChecked();
    expect(enabledQueryLog.every((key) => key === "workspaces" || key === "invitations" || key === "inbox-entry" || key === "personal-knowledge")).toBe(true);
    expect(getCurrentWsId()).toBeNull();
    expect(getCurrentSlug()).toBeNull();
    expect(navigationPush).not.toHaveBeenCalled();
  });

  it("keeps chat unread observation when the chat favorite is removed", () => {
    chatSessions.current = [{id:"chat-unread",unread_count:4}];
    renderWithI18n(<AppSidebar />);
    const owner=JSON.stringify(["http://127.0.0.1:8080","user-1"]);
    act(() => { useSidebarPreferences.getState().setPinnedNavigation(owner,["myIssues"]); useSidebarPreferences.getState().setNavigationMode(owner,"simple"); });
    expect(screen.queryByRole("link", {name:"AI Chat"})).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name:"More"})).toHaveAccessibleDescription("AI Chat has 4 unread messages");
  });

  it.each([true, false])("omits empty and nested sidebar groups in simple mode (hasWorkspace: %s)", (hasWorkspace) => {
    if (!hasWorkspace) {
      navigation.current = { pathname: "/account", search: "" };
      setCurrentWorkspace(null, null);
    }
    const { container } = renderWithI18n(<AppSidebar navigationWorkspace={hasWorkspace ? undefined : null} />);
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    act(() => useSidebarPreferences.getState().setNavigationMode(owner, "simple"));
    const content = container.querySelector('[data-slot="sidebar-content"]')!;
    const groups = [...content.querySelectorAll('[data-slot="sidebar-group"]')];
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.textContent?.trim().length).toBeGreaterThan(0);
      expect(group.parentElement?.closest('[data-slot="sidebar-group"]')).toBeNull();
    }
  });
});


async function openSidebarSettings() {
  if (screen.queryByRole("menuitemradio", { name: "Full" })) return;
  const trigger = await screen.findByRole("menuitem", { name: "Sidebar settings" });
  act(() => trigger.focus());
  await userEvent.keyboard("{ArrowRight}");
  await screen.findByRole("menuitemradio", { name: "Full" });
}

describe("account-menu navigation preferences", () => {
  beforeEach(() => { menuState.real = true; });

  it.each(["expanded", "collapsed", "compact"] as const)("switches modes in place from the %s account menu", async (presentation) => {
    sidebarState.state = presentation === "expanded" ? "expanded" : "collapsed";
    sidebarState.isCompact = presentation === "compact";
    const owner = JSON.stringify(["http://127.0.0.1:8080", "user-1"]);
    useSidebarPreferences.getState().setPinnedNavigation(owner, ["myIssues", "agents"]);
    const beforeGroups = useSidebarPreferences.getState().groups;
    const beforePins = pins.current;
    renderWithI18n(<AppSidebar />);
    expect(screen.queryByRole("button", { name: "Simple" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Full" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Customize navigation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Navigation mode" })).not.toBeInTheDocument();
    const account = screen.getByRole("button", { name: "Alex" });
    fireEvent.click(account);
    await openSidebarSettings();
    const full = await screen.findByRole("menuitemradio", { name: "Full" });
    expect(full).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitem", { name: "Edit simple navigation" })).toBeVisible();
    expect(screen.getByText("Show all available navigation groups and features.")).toBeVisible();
    const simple = screen.getByRole("menuitemradio", { name: "Simple" });
    await userEvent.click(simple);
    expect(simple).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitem", { name: "Edit simple navigation" })).toBeVisible();
    expect(screen.getByText("Show your favorites. Find every feature in More.")).toBeVisible();
    expect(useSidebarPreferences.getState().navigationByOwner[owner]).toEqual({ mode: "simple", pinnedEntryIds: ["myIssues", "agents"], simpleModeHintSeen: true });
    expect(sidebarState.state).toBe(presentation === "expanded" ? "expanded" : "collapsed");
    expect(useSidebarPreferences.getState().groups).toBe(beforeGroups);
    expect(pins.current).toBe(beforePins);
    expect(navigationPush).not.toHaveBeenCalled();
    simple.focus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(full).toHaveAttribute("aria-checked", "true");
    expect(screen.getAllByRole("menu")).toHaveLength(2);
    await userEvent.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(account).toHaveFocus());
  });

  it("returns Escape focus to the account trigger after editing a comment and pointer switching modes", async () => {
    renderWithI18n(<><div contentEditable suppressContentEditableWarning role="textbox" aria-label="Comment draft" /><AppSidebar /></>);
    const draft = screen.getByRole("textbox", { name: "Comment draft" });
    await userEvent.click(draft);
    await userEvent.keyboard("Keep this comment");
    expect(draft).toHaveFocus();
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    await openSidebarSettings();
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    await userEvent.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(account).toHaveFocus());
    expect(draft).toHaveTextContent("Keep this comment");
  });

  it("closes the submenu before the root menu on Escape", async () => {
    renderWithI18n(<AppSidebar />);
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    await openSidebarSettings();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Simple" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitemradio", { name: "Simple" })).not.toBeInTheDocument());
    expect(screen.getByRole("menuitem", { name: "Sidebar settings" })).toHaveFocus();
    expect(screen.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(account).toHaveFocus());
  });

  it("preserves an outside pointer focus target when the account menu closes", async () => {
    renderWithI18n(<><input aria-label="Outside field" /><AppSidebar /></>);
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSidebarSettings();
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    const outside = screen.getByRole("textbox", { name: "Outside field" });
    await userEvent.click(outside);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(outside).toHaveFocus();
  });

  it.each(["expanded", "collapsed"] as const)("returns %s editor focus to the account trigger after closing the menu", async (state) => {
    const user = userEvent.setup();
    sidebarState.state = state;
    renderWithI18n(<AppSidebar />);
    const account = screen.getByRole("button", { name: "Alex" });
    await user.click(account);
    await openSidebarSettings();
    await user.click(await screen.findByRole("menuitemradio", { name: "Simple" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit simple navigation" }));
    const editor = await screen.findByRole("dialog", { name: "Customize navigation" });
    await waitFor(() => expect(editor).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(account).toHaveFocus());
  });

  it("opens personal content without a workspace and returns to the same avatar", async () => {
    navigation.current = { pathname: "/account", search: "view=participating" };
    setCurrentWorkspace(null, null);
    enabledQueryLog.length = 0;
    renderWithI18n(<AppSidebar navigationWorkspace={null} />);
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Personal settings profile" });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(enabledQueryLog.every((key) => key === "workspaces" || key === "invitations" || key === "inbox-entry" || key === "personal-knowledge")).toBe(true);
    expect(getCurrentWsId()).toBeNull();
    expect(navigationPush).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Close personal settings" }));
    await waitFor(() => expect(account).toHaveFocus());
  });

  it("closes an open account menu when the viewer or route changes", async () => {
    const view = renderWithI18n(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await screen.findByRole("menu");
    navigation.current = { pathname: "/acme/projects" };
    view.rerender(<AppSidebar />);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Alex" }));
    await screen.findByRole("menu");
    authState.user.id = "user-2";
    view.rerender(<AppSidebar />);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    authState.user.id = "user-1";
  });
});
