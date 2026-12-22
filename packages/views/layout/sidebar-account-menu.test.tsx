import { useRef, useState } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { configStore } from "@multica/core/config";
import { Sidebar, SidebarProvider } from "@multica/ui/components/ui/sidebar";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import { SidebarAccountMenu } from "./sidebar-account-menu";

const mocks = vi.hoisted(() => ({
  auth: { status: "authenticated", user: { id: "viewer", name: "Alex", email: "alex@example.test" } },
  theme: { theme: "system", resolvedTheme: "dark", setTheme: vi.fn<(value: string) => void | Promise<boolean>>() },
  toast: { success: vi.fn(), error: vi.fn() },
  logout: vi.fn(), settings: vi.fn(), edit: vi.fn(), feedback: vi.fn(), introduction: vi.fn(),
}));
vi.mock("@multica/core/auth", () => ({ useAuthStore: Object.assign((selector: (state: typeof mocks.auth) => unknown) => selector(mocks.auth), { getState: () => mocks.auth }) }));
vi.mock("@multica/ui/components/common/theme-provider", () => ({ useTheme: () => mocks.theme }));
vi.mock("../auth", () => ({ useLogout: () => mocks.logout }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
let client: ApiClient;
const navigation: NavigationAdapter = { pathname: "/acme/issues", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (path) => path };
function Menu({ ready = true, version = false, guide = false }: { ready?: boolean; version?: boolean; guide?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"simple" | "full">("full");
  return <SidebarAccountMenu triggerRef={trigger} returnFocus={() => trigger.current}
    preferences={{ owner: "viewer", ready, mode, simpleModeHintSeen: true, pinnedEntryIds: ["myIssues"], setMode,
      markSimpleModeHintSeen: vi.fn(), setPinnedEntryIds: vi.fn(), resetPinnedEntryIds: vi.fn() }}
    pageGuide={guide ? { id: "mcp" } : undefined} onPageIntroduction={guide ? mocks.introduction : undefined}
    onOpenSettings={mocks.settings} onEditNavigation={mocks.edit} onFeedback={mocks.feedback}
    versionSlot={version ? <span>Desktop version 1.0</span> : undefined} />;
}
function shell({ collapsed = false, ready = true, workspace = "acme" as string | null, version = false, guide = false } = {}) {
  return <WorkspaceSlugProvider slug={workspace}><NavigationProvider value={navigation}><SidebarProvider defaultOpen={!collapsed}><Sidebar collapsible="icon"><Menu ready={ready} version={version} guide={guide} /></Sidebar></SidebarProvider></NavigationProvider></WorkspaceSlugProvider>;
}
async function openSubmenu(name: string) {
  const trigger = await screen.findByRole("menuitem", { name });
  act(() => trigger.focus());
  await userEvent.keyboard("{ArrowRight}");
}
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.auth.status = "authenticated";
  mocks.auth.user.id = "viewer";
  mocks.auth.user.name = "Alex";
  mocks.theme.theme = "system";
  mocks.theme.resolvedTheme = "dark";
  mocks.theme.setTheme.mockReset();
  configStore.getState().setServerVersion("");
  client = new ApiClient("http://server.test");
  setApiInstance(client);
});

describe("C account menu", () => {
  it("puts the contextual introduction first and hands off without navigating", async () => {
    renderWithI18n(shell({ guide: true }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSubmenu("Help and feedback");
    const entry = await screen.findByRole("menuitem", { name: "Current page introduction" });
    expect(entry).toHaveTextContent("MCP");
    const menu = entry.closest('[role="menu"]');
    expect(menu && within(menu as HTMLElement).getAllByRole("menuitem")[0]).toBe(entry);
    await userEvent.click(entry);
    expect(mocks.introduction).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("offers the clickable identity and six rows in order with account-safe destinations", async () => {
    renderWithI18n(shell({ workspace: null }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    // Base UI opens pointer-triggered menus on the next animation frame.
    const root = await screen.findByRole("menu");
    expect(within(root).getAllByRole("menuitem").map((node) => node.getAttribute("aria-label") || node.textContent)).toEqual([
      "Edit profile", "Sidebar settings", "Preferences", "Shortcuts", "Help and feedback", "Log out",
    ]);
    expect(within(root).getAllByRole("menuitemradio").map((node) => node.textContent)).toEqual(["Light", "Dark", "System"]);
    expect(screen.getByRole("menuitem", { name: "Edit profile" })).toHaveAccessibleDescription("Alex · alex@example.test");
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit profile" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("profile");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Preferences" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("preferences");
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Shortcuts" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("shortcuts");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("keeps System selected independently of resolved appearance and awaits failed or deferred theme writes", async () => {
    let settle!: (saved: boolean) => void;
    mocks.theme.setTheme.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    const view = renderWithI18n(shell());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    const system = await screen.findByRole("menuitemradio", { name: "System" });
    expect(system).toHaveAttribute("aria-checked", "true");
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(mocks.theme.setTheme).toHaveBeenCalledTimes(1);
    expect(system).toHaveAttribute("aria-checked", "true");
    expect(mocks.toast.success).not.toHaveBeenCalled();
    await act(async () => settle(false));
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeVisible();
    mocks.theme.setTheme.mockImplementationOnce(() => { mocks.theme.theme = "light"; });
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    view.rerender(shell());
    expect(screen.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("menu")).toBeVisible();
  });

  it("keeps favorites editable in Full, retains that mode, and closes each submenu before its root", async () => {
    renderWithI18n(shell());
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    await openSubmenu("Sidebar settings");
    expect(await screen.findByRole("menuitemradio", { name: "Full" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Favorites appear in Simple mode. Editing them keeps your current mode.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("menuitem", { name: "Sidebar settings" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(account).toHaveFocus());
    await userEvent.click(account);
    await openSubmenu("Sidebar settings");
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit simple navigation" }));
    expect(mocks.edit).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await userEvent.click(account);
    await openSubmenu("Sidebar settings");
    expect(await screen.findByRole("menuitemradio", { name: "Full" })).toHaveAttribute("aria-checked", "true");
  });

  it("returns to the sidebar submenu trigger on Escape after pointer selection without dismissing the root", async () => {
    renderWithI18n(shell());
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    const sidebarSettings = await screen.findByRole("menuitem", { name: "Sidebar settings" });
    await userEvent.click(sidebarSettings);
    const simple = await screen.findByRole("menuitemradio", { name: "Simple" });
    await userEvent.click(simple);
    expect(simple).toHaveAttribute("aria-checked", "true");
    await userEvent.unhover(simple);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(sidebarSettings).toHaveFocus());
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeVisible();
    expect(screen.queryByRole("menuitemradio", { name: "Simple" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(account).toHaveFocus());
  });

  it("keeps click-open help stable across pointer travel and returns to its trigger on Escape", async () => {
    renderWithI18n(shell({ workspace: null }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    const help = await screen.findByRole("menuitem", { name: "Help and feedback" });
    await userEvent.click(help);
    const feedback = await screen.findByRole("menuitem", { name: "Feedback" });
    await userEvent.hover(feedback);
    await userEvent.unhover(feedback);
    act(() => feedback.focus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(help).toHaveFocus());
    expect(screen.queryByRole("menuitem", { name: "Feedback" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeVisible();
  });

  it("does not restore avatar focus over an outside control used to dismiss the menu", async () => {
    renderWithI18n(<><button>Outside action</button>{shell()}</>);
    const outside = screen.getByRole("button", { name: "Outside action" });
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await screen.findByRole("menuitem", { name: "Log out" });
    await userEvent.click(outside);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(outside).toHaveFocus();
  });

  it("keeps mode and favorites unavailable until hydration is ready", async () => {
    renderWithI18n(shell({ ready: false }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSubmenu("Sidebar settings");
    expect(await screen.findByRole("menuitemradio", { name: "Simple" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Edit simple navigation" })).toHaveAttribute("aria-disabled", "true");
  });

  it.each([false, true])("persists a width and restores the same visible avatar after expansion (collapsed: %s)", async (collapsed) => {
    const { container } = renderWithI18n(shell({ collapsed }));
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    await openSubmenu("Sidebar settings");
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "320 pixels" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(container.querySelector('[data-slot="sidebar"]')).toHaveAttribute("data-state", "expanded");
    expect(localStorage.getItem("sidebar_width")).toBe("320");
    expect(screen.getByRole("button", { name: "Alex" })).toBe(account);
    await waitFor(() => expect(account).toHaveFocus());
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("shares real assistance, factual versions and account-scoped help links in account context", async () => {
    configStore.getState().setServerVersion("1.2.3");
    renderWithI18n(shell({ workspace: null, version: true }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSubmenu("Help and feedback");
    expect(await screen.findByRole("menuitem", { name: "Feedback" })).toBeVisible();
    expect(screen.getByText("Server version 1.2.3")).toBeVisible();
    expect(screen.getByText("Desktop version 1.0")).toBeVisible();
    // Docs and Changelog stay reachable without a workspace; help-launcher.test.tsx
    // owns the href matrix, this pins that the account menu wires the same content.
    expect(screen.getByRole("menuitem", { name: "Docs" })).toHaveAttribute("href", "/account?view=current&help=docs");
    expect(screen.getByRole("menuitem", { name: "Changelog" })).toHaveAttribute("href", "/account?view=current&help=changelog");
    await userEvent.click(screen.getByRole("menuitem", { name: "Feedback" }));
    expect(mocks.feedback).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("keeps Chinese labels, complete identity and the existing logout action", async () => {
    const name = "很长的显示名称".repeat(15);
    const originalName = mocks.auth.user.name;
    mocks.auth.user.name = name;
    renderWithI18n(shell(), { locale: "zh-Hans" });
    await userEvent.click(screen.getByRole("button", { name }));
    const profile = await screen.findByRole("menuitem", { name: "编辑个人资料" });
    expect(profile).toHaveAccessibleDescription(`${name} · alex@example.test`);
    expect(screen.getByRole("menuitemradio", { name: "跟随系统" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitem", { name: "侧栏设置" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "偏好设置" })).toBeVisible();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    expect(mocks.logout).toHaveBeenCalledOnce();
    mocks.auth.user.name = originalName;
  });

  it("closes a menu on same-viewer session replacement and suppresses the old theme confirmation", async () => {
    let settle!: (value: boolean) => void;
    mocks.theme.setTheme.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    const view = renderWithI18n(shell());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    client.invalidateSession();
    view.rerender(shell());
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await act(async () => settle(true));
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("lets a replacement session save its theme without an old completion releasing the new pending operation", async () => {
    let finishOld!: (value: boolean) => void;
    let finishCurrent!: (value: boolean) => void;
    mocks.theme.setTheme
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishCurrent = resolve; }));
    const view = renderWithI18n(shell());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    client.invalidateSession();
    view.rerender(shell());
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    expect(mocks.theme.setTheme).toHaveBeenCalledTimes(2);
    await act(async () => finishOld(true));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Light" }));
    expect(mocks.theme.setTheme).toHaveBeenCalledTimes(2);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    await act(async () => finishCurrent(true));
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
  });
});
