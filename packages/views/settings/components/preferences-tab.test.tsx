import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../../locales/en/common.json";
import enAuth from "../../locales/en/auth.json";
import enLayout from "../../locales/en/layout.json";
import enSettings from "../../locales/en/settings.json";

const mockPersist = vi.hoisted(() => vi.fn());
const mockUpdateMe = vi.hoisted(() => vi.fn());
const sessionRef = vi.hoisted(() => ({ current: "session-1" }));
const apiRef = vi.hoisted(() => ({ current: { updateMe: mockUpdateMe, getSessionScope: () => sessionRef.current } }));
const mockToastWarning = vi.hoisted(() => vi.fn());
const mockToastError = vi.hoisted(() => vi.fn());
const mockToastSuccess = vi.hoisted(() => vi.fn());
const mockSetTheme = vi.hoisted(() => vi.fn());
const mockSetUser = vi.hoisted(() => vi.fn());
const userRef = vi.hoisted(() => ({
  current: null as { id: string; timezone?: string | null } | null,
}));

vi.mock("@multica/core/paths", async () => ({
  ...await vi.importActual<typeof import("@multica/core/paths")>("@multica/core/paths"),
  useCurrentWorkspace: () => ({ id: "workspace-1", slug: "acme" }),
}));
vi.mock("../../layout/use-sidebar-navigation-preferences", async () => {
  const { useSidebarPreferences, DEFAULT_SIDEBAR_NAVIGATION } = await import("@multica/core/navigation");
  return { useSidebarNavigationPreferences: () => {
    const owner = "test-owner";
    const value = useSidebarPreferences((state) => state.navigationByOwner[owner] ?? DEFAULT_SIDEBAR_NAVIGATION);
    return { ...value, owner, ready: true,
      setMode: (mode: "simple" | "full") => useSidebarPreferences.getState().setNavigationMode(owner, mode),
      setPinnedEntryIds: (ids: import("@multica/core/navigation").SidebarEntryId[]) => useSidebarPreferences.getState().setPinnedNavigation(owner, ids),
      resetPinnedEntryIds: () => useSidebarPreferences.getState().resetPinnedNavigation(owner),
    };
  } };
});

vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => ({ theme: "light", setTheme: mockSetTheme }),
}));

vi.mock("@multica/core/i18n/react", async () => {
  const actual =
    await vi.importActual<typeof import("@multica/core/i18n/react")>(
      "@multica/core/i18n/react",
    );
  return {
    ...actual,
    useLocaleAdapter: () => ({
      persist: mockPersist,
      getUserChoice: () => null,
      getSystemPreferences: () => [],
    }),
  };
});

vi.mock("@multica/core/api", () => ({
  api: { updateMe: mockUpdateMe },
  getApi: () => apiRef.current,
}));

// Callable-store mock (CLAUDE.md pattern) — the real useChatStore is a
// Proxy singleton that throws until registerChatStore() runs at app boot.
const chatState = vi.hoisted(() => ({
  floatingChatEnabled: false,
  setFloatingChatEnabled: (v: boolean) => {
    chatState.floatingChatEnabled = v;
  },
}));
vi.mock("@multica/core/chat", () => ({
  useChatStore: Object.assign(
    (selector?: (s: typeof chatState) => unknown) =>
      selector ? selector(chatState) : chatState,
    { getState: () => chatState },
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    warning: mockToastWarning,
    error: mockToastError,
    success: mockToastSuccess,
  },
}));

vi.mock("@multica/core/auth", async () => {
  const actual =
    await vi.importActual<typeof import("@multica/core/auth")>(
      "@multica/core/auth",
    );
  type AuthState = {
    user: typeof userRef.current;
    setUser: typeof mockSetUser;
    status: "authenticated" | "unauthenticated";
  };
  const state = (): AuthState => ({
    user: userRef.current,
    status: userRef.current ? "authenticated" : "unauthenticated",
    setUser: mockSetUser,
  });
  const useAuthStore = Object.assign(
    (sel?: (s: AuthState) => unknown) =>
      sel ? sel(state()) : state(),
    { getState: state },
  );
  return { ...actual, useAuthStore };
});

import { PreferencesTab } from "./preferences-tab";
import {
  DEFAULT_MANUAL_CREATE_FIELDS,
  DEFAULT_QUICK_CREATE_FIELDS,
  useIssueCreateSettingsStore,
} from "@multica/core/issues/stores/issue-create-settings-store";

const TEST_RESOURCES = {
  en: { common: enCommon, auth: enAuth, settings: enSettings, layout: enLayout },
};

const navigationQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function I18nWrapper({ children }: { children: ReactNode }) {
  return (
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <QueryClientProvider client={navigationQueryClient}>{children}</QueryClientProvider>
    </I18nProvider>
  );
}

describe("PreferencesTab — Create-issue field visibility", () => {
  // Migrated from the standalone IssueTab suite when the tab merged into
  // Preferences. Named queries instead of positional indexing: the merged
  // page also renders the sticky-comment-bar and floating-chat switches, so
  // index-based lookup across all switches would be brittle.
  beforeEach(() => {
    vi.clearAllMocks();
    sessionRef.current = "session-1";
    userRef.current = null;
    useIssueCreateSettingsStore.setState({
      quickCreateFields: DEFAULT_QUICK_CREATE_FIELDS,
      manualCreateFields: DEFAULT_MANUAL_CREATE_FIELDS,
    });
  });

  afterEach(() => {
    cleanup();
    useIssueCreateSettingsStore.setState({
      quickCreateFields: DEFAULT_QUICK_CREATE_FIELDS,
      manualCreateFields: DEFAULT_MANUAL_CREATE_FIELDS,
    });
  });

  it("renders a switch per create-mode field with the persisted selection", () => {
    render(<PreferencesTab />, { wrapper: I18nWrapper });

    // Quick create (agent mode): project on, priority/due date off.
    expect(screen.getAllByRole("switch", { name: "Project" })[0]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Priority" })[0]).not.toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Due date" })[0]).not.toBeChecked();

    // Manual create keeps the classic toolbar; dates start hidden. Index [1]
    // picks the manual row of a name that both sections carry.
    expect(screen.getAllByRole("switch", { name: "Status" })[0]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Priority" })[1]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Assignee" })[0]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Project" })[1]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Labels" })[0]).toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Start date" })[0]).not.toBeChecked();
    expect(screen.getAllByRole("switch", { name: "Due date" })[1]).not.toBeChecked();
  });

  it("persists enabling a quick create field", async () => {
    const user = userEvent.setup();
    render(<PreferencesTab />, { wrapper: I18nWrapper });

    await user.click(screen.getAllByRole("switch", { name: "Priority" })[0]!);

    expect(useIssueCreateSettingsStore.getState().quickCreateFields).toEqual([
      "project",
      "priority",
    ]);
  });

  it("persists hiding a manual create field without touching quick create", async () => {
    const user = userEvent.setup();
    render(<PreferencesTab />, { wrapper: I18nWrapper });

    await user.click(screen.getAllByRole("switch", { name: "Labels" })[0]!);

    expect(useIssueCreateSettingsStore.getState().manualCreateFields).toEqual([
      "status",
      "priority",
      "assignee",
      "project",
    ]);
    expect(useIssueCreateSettingsStore.getState().quickCreateFields).toEqual([
      "project",
    ]);
  });
});

describe("PreferencesTab — Floating chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionRef.current = "session-1";
    userRef.current = null;
    chatState.floatingChatEnabled = false;
  });

  afterEach(() => {
    cleanup();
    chatState.floatingChatEnabled = false;
  });

  it("toggles the floating window and confirms with a saved toast", async () => {
    const user = userEvent.setup();
    render(<PreferencesTab />, { wrapper: I18nWrapper });

    const toggle = screen.getByRole("switch", { name: "Floating chat window" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(toggle);

    expect(chatState.floatingChatEnabled).toBe(true);
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });
});


describe("PreferencesTab — Navigation", () => {
  afterEach(cleanup);
  it("shares mode and favorites with the sidebar store and resets favorites without changing mode", async () => {
    const { useSidebarPreferences } = await import("@multica/core/navigation");
    useSidebarPreferences.setState({ navigationByOwner: {} });
    const user = userEvent.setup();
    render(<PreferencesTab />, { wrapper: I18nWrapper });
    expect(
      screen.getByText("Show your favorites. Find every feature in More."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Simple" }));
    expect(useSidebarPreferences.getState().navigationByOwner["test-owner"]?.mode).toBe("simple");
    await user.click(screen.getByRole("button", { name: "Customize navigation" }));
    await user.click(screen.getByRole("checkbox", { name: "AI Chat" }));
    expect(useSidebarPreferences.getState().navigationByOwner["test-owner"]?.pinnedEntryIds).not.toContain("chat");
    await user.click(screen.getByRole("button", { name: "Reset favorites" }));
    expect(useSidebarPreferences.getState().navigationByOwner["test-owner"]).toEqual({
      mode: "simple",
      pinnedEntryIds: ["chat", "myIssues", "issues", "projects", "agents"],
      simpleModeHintSeen: false,
    });
    await user.click(screen.getByRole("button", { name: "Close navigation panel" }));
    await user.click(screen.getByRole("button", { name: "Full" }));
    expect(useSidebarPreferences.getState().navigationByOwner["test-owner"]?.mode).toBe("full");
    expect(
      screen.getByText("Show all available navigation groups and features."),
    ).toBeInTheDocument();
  });
  it("updates and persists sidebar width presets when rendered inside SidebarProvider", async () => {
    const { SidebarProvider } = await import("@multica/ui/components/ui/sidebar");
    localStorage.removeItem("sidebar_width");
    const user = userEvent.setup();
    render(
      <SidebarProvider defaultOpen>
        <PreferencesTab />
      </SidebarProvider>,
      { wrapper: I18nWrapper },
    );
    const widthTrigger = screen.getByRole("combobox", { name: "Sidebar width" });
    expect(widthTrigger).toHaveTextContent("276 px (Default)");
    await user.click(widthTrigger);
    await user.click(await screen.findByRole("option", { name: "320 px" }));
    expect(localStorage.getItem("sidebar_width")).toBe("320");
    expect(widthTrigger).toHaveTextContent("320 px");
  });
});

// Personal behavior matrices live in personal-preferences.test.tsx.
it("composes personal controls alongside the existing workspace preferences", () => {
  userRef.current = { id: "user-1" };
  render(<PreferencesTab />, { wrapper: I18nWrapper });
  expect(screen.getByRole("combobox", { name: "Language" })).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Sticky comment bar" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Customize navigation" })).toBeInTheDocument();
  expect(screen.getAllByRole("switch", { name: "Project" })).toHaveLength(2);
  expect(screen.getByRole("switch", { name: "Floating chat window" })).toBeInTheDocument();
});
