import { useRef } from "react";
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
  auth: {
    status: "authenticated",
    user: { id: "viewer", name: "Alex", email: "alex@example.test" as string | null },
  },
  theme: {
    theme: "system",
    resolvedTheme: "dark",
    setTheme: vi.fn<(value: string) => void | Promise<boolean>>(),
  },
  toast: { success: vi.fn(), error: vi.fn() },
  logout: vi.fn(),
  settings: vi.fn(),
  feedback: vi.fn(),
  introduction: vi.fn(),
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector: (state: typeof mocks.auth) => unknown) => selector(mocks.auth),
    { getState: () => mocks.auth },
  ),
}));
vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => mocks.theme,
}));
vi.mock("../auth", () => ({ useLogout: () => mocks.logout }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

let client: ApiClient;
const navigation: NavigationAdapter = {
  pathname: "/acme/issues",
  searchParams: new URLSearchParams(),
  hash: "",
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  getShareableUrl: (path) => path,
};

function Menu({ version = false, guide = false }: { version?: boolean; guide?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <SidebarAccountMenu
      ownerKey="viewer"
      triggerRef={trigger}
      returnFocus={() => trigger.current}
      pageGuide={guide ? { id: "mcp" } : undefined}
      onPageIntroduction={guide ? mocks.introduction : undefined}
      onOpenSettings={mocks.settings}
      onFeedback={mocks.feedback}
      versionSlot={version ? <span>Desktop version 1.0</span> : undefined}
    />
  );
}

function shell({
  collapsed = false,
  workspace = "acme" as string | null,
  version = false,
  guide = false,
} = {}) {
  return (
    <WorkspaceSlugProvider slug={workspace}>
      <NavigationProvider value={navigation}>
        <SidebarProvider defaultOpen={!collapsed}>
          <Sidebar collapsible="icon">
            <Menu version={version} guide={guide} />
          </Sidebar>
        </SidebarProvider>
      </NavigationProvider>
    </WorkspaceSlugProvider>
  );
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
  mocks.auth.user.email = "alex@example.test";
  mocks.theme.theme = "system";
  mocks.theme.resolvedTheme = "dark";
  mocks.theme.setTheme.mockReset();
  configStore.getState().setServerVersion("");
  client = new ApiClient("http://server.test");
  setApiInstance(client);
});

describe("SidebarAccountMenu", () => {
  it("puts the contextual introduction first in Help and hands off without navigating", async () => {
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

  it("exposes a single Settings entry, isolates Log out with a separator, and marks only Help as a submenu", async () => {
    renderWithI18n(shell({ workspace: null }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    const root = await screen.findByRole("menu");
    const items = within(root).getAllByRole("menuitem");
    expect(items.map((node) => node.getAttribute("aria-label") || node.textContent)).toEqual([
      "Edit profile",
      "Settings",
      "Shortcuts",
      "Help and feedback",
      "Log out",
    ]);
    expect(screen.queryByRole("menuitem", { name: "Sidebar settings" })).not.toBeInTheDocument();

    // Only the submenu trigger carries submenu semantics; dialog entries do not.
    expect(screen.getByRole("menuitem", { name: "Help and feedback" })).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getByRole("menuitem", { name: "Settings" })).not.toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getByRole("menuitem", { name: "Shortcuts" })).not.toHaveAttribute("aria-haspopup", "menu");

    // Log out is separated from Help and feedback by an explicit separator.
    const helpItem = screen.getByRole("menuitem", { name: "Help and feedback" });
    const logoutItem = screen.getByRole("menuitem", { name: "Log out" });
    const separators = within(root).getAllByRole("separator");
    const hasSeparatorBetweenHelpAndLogout = separators.some(
      (sep) =>
        Boolean(helpItem.compareDocumentPosition(sep) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        Boolean(sep.compareDocumentPosition(logoutItem) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    expect(hasSeparatorBetweenHelpAndLogout).toBe(true);

    // Compact icon theme radios keep accessible names.
    expect(within(root).getAllByRole("menuitemradio").map((node) => node.getAttribute("aria-label"))).toEqual([
      "Light",
      "Dark",
      "System",
    ]);
    expect(screen.getByRole("menuitem", { name: "Edit profile" })).toHaveAccessibleDescription(
      "Alex · alex@example.test",
    );

    await userEvent.click(screen.getByRole("menuitem", { name: "Edit profile" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("profile");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("preferences");

    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Shortcuts" }));
    expect(mocks.settings).toHaveBeenLastCalledWith("shortcuts");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("shows Edit profile as the identity subtitle when the user has no email", async () => {
    mocks.auth.user.email = "";
    renderWithI18n(shell(), { locale: "zh-Hans" });
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    const profile = await screen.findByRole("menuitem", { name: "编辑个人资料" });
    expect(profile).toHaveTextContent("Alex");
    expect(profile).toHaveTextContent("编辑个人资料");
    expect(profile).toHaveAccessibleDescription("Alex");
  });

  it("keeps System selected independently of resolved appearance and guards overlapping theme writes", async () => {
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
    await act(async () => settle(false));
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeVisible();

    mocks.theme.setTheme.mockImplementationOnce(() => {
      mocks.theme.theme = "light";
    });
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    view.rerender(shell());
    expect(screen.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeVisible();
  });

  it("surfaces an error toast when saving the theme rejects", async () => {
    mocks.theme.setTheme.mockRejectedValueOnce(new Error("boom"));
    renderWithI18n(shell());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Could not save the theme. Try again."));
  });

  it("returns to the Help trigger on Escape without dismissing the root menu", async () => {
    renderWithI18n(shell({ workspace: null }));
    const account = screen.getByRole("button", { name: "Alex" });
    await userEvent.click(account);
    const help = await screen.findByRole("menuitem", { name: "Help and feedback" });
    await openSubmenu("Help and feedback");
    const feedback = await screen.findByRole("menuitem", { name: "Feedback" });
    act(() => feedback.focus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(help).toHaveFocus());
    expect(screen.queryByRole("menuitem", { name: "Feedback" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(account).toHaveFocus());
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

  it("shares real assistance, factual versions and account-scoped help links in account context", async () => {
    configStore.getState().setServerVersion("1.2.3");
    renderWithI18n(shell({ workspace: null, version: true }));
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await openSubmenu("Help and feedback");
    expect(await screen.findByRole("menuitem", { name: "Feedback" })).toBeVisible();
    expect(screen.getByText("Server version 1.2.3")).toBeVisible();
    expect(screen.getByText("Desktop version 1.0")).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Docs" })).toHaveAttribute("href", "/account?view=current&help=docs");
    expect(screen.getByRole("menuitem", { name: "Changelog" })).toHaveAttribute(
      "href",
      "/account?view=current&help=changelog",
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Feedback" }));
    expect(mocks.feedback).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("keeps Chinese labels, complete identity and the existing logout action", async () => {
    const name = "很长的显示名称".repeat(15);
    mocks.auth.user.name = name;
    renderWithI18n(shell(), { locale: "zh-Hans" });
    await userEvent.click(screen.getByRole("button", { name }));
    const profile = await screen.findByRole("menuitem", { name: "编辑个人资料" });
    expect(profile).toHaveAccessibleDescription(`${name} · alex@example.test`);
    expect(screen.getByRole("menuitemradio", { name: "跟随系统" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("menuitem", { name: "侧栏设置" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "设置" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "快捷键" })).toBeVisible();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    expect(mocks.logout).toHaveBeenCalledOnce();
  });

  it("closes a menu on same-viewer session replacement and suppresses stale theme errors", async () => {
    let failOld!: (err: Error) => void;
    mocks.theme.setTheme.mockImplementationOnce(
      () => new Promise((_, reject) => { failOld = reject; }),
    );
    const view = renderWithI18n(shell());
    await userEvent.click(screen.getByRole("button", { name: "Alex" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Light" }));
    client.invalidateSession();
    view.rerender(shell());
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await act(async () => failOld(new Error("stale")));
    expect(mocks.toast.error).not.toHaveBeenCalled();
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
    await act(async () => finishCurrent(true));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Light" }));
    expect(mocks.theme.setTheme).toHaveBeenCalledTimes(3);
  });
});
