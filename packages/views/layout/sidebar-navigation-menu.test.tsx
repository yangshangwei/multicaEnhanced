import { useRef, useState } from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { Sidebar, SidebarProvider } from "@multica/ui/components/ui/sidebar";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import { SidebarNavigationMenu } from "./sidebar-navigation-menu";

const mocks = vi.hoisted(() => ({
  auth: { status: "authenticated", user: { id: "viewer", name: "Alex", email: "alex@example.test" } },
  edit: vi.fn(),
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: Object.assign(
    (selector: (state: typeof mocks.auth) => unknown) => selector(mocks.auth),
    { getState: () => mocks.auth },
  ),
}));

const navigation: NavigationAdapter = {
  pathname: "/acme/issues",
  searchParams: new URLSearchParams(),
  hash: "",
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  getShareableUrl: (path) => path,
};

function Harness({ ready = true, initialMode = "full" as "simple" | "full" }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"simple" | "full">(initialMode);
  return (
    <NavigationProvider value={navigation}>
      <SidebarProvider defaultOpen>
        <Sidebar collapsible="icon">
          <SidebarNavigationMenu
            triggerRef={trigger}
            onEditNavigation={mocks.edit}
            preferences={{
              owner: "viewer",
              ready,
              mode,
              simpleModeHintSeen: true,
              pinnedEntryIds: ["myIssues"],
              setMode,
              markSimpleModeHintSeen: vi.fn(),
              setPinnedEntryIds: vi.fn(),
              resetPinnedEntryIds: vi.fn(),
            }}
          />
        </Sidebar>
      </SidebarProvider>
    </NavigationProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setApiInstance(new ApiClient("http://server.test"));
});

describe("SidebarNavigationMenu", () => {
  it("switches mode in place, keeps favorites editable in Full, and returns focus on Escape", async () => {
    renderWithI18n(<Harness />);
    const trigger = screen.getByRole("button", { name: "Customize sidebar" });
    await userEvent.click(trigger);

    expect(await screen.findByRole("menuitemradio", { name: "Full" })).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText("Favorites appear in Simple mode. Editing them keeps your current mode."),
    ).toBeVisible();

    await userEvent.click(screen.getByRole("menuitemradio", { name: "Simple" }));
    expect(screen.getByRole("menuitemradio", { name: "Simple" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menu")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("hands off to the navigation editor with the trigger element and preserves current mode", async () => {
    renderWithI18n(<Harness initialMode="full" />);
    const trigger = screen.getByRole("button", { name: "Customize sidebar" });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit simple navigation" }));
    expect(mocks.edit).toHaveBeenCalledWith(trigger);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    await userEvent.click(trigger);
    expect(await screen.findByRole("menuitemradio", { name: "Full" })).toHaveAttribute("aria-checked", "true");
  });

  it("disables mode and favorites editing until preferences hydrate", async () => {
    renderWithI18n(<Harness ready={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Customize sidebar" }));
    expect(await screen.findByRole("menuitemradio", { name: "Simple" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Edit simple navigation" })).toHaveAttribute("aria-disabled", "true");
  });

  it("renders Chinese labels cleanly", async () => {
    renderWithI18n(<Harness />, { locale: "zh-Hans" });
    await userEvent.click(screen.getByRole("button", { name: "自定义侧栏" }));
    expect(await screen.findByRole("menuitemradio", { name: "完整" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitem", { name: "编辑精简导航" })).toBeVisible();
  });
});
