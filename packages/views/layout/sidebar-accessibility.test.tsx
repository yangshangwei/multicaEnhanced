import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  SidebarWidthOptions,
} from "@multica/ui/components/ui/sidebar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { renderWithI18n } from "../test/i18n";

describe("sidebar accessible controls", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("innerWidth", 1440);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports expanded state and a stable controlled sidebar across toggles", async () => {
    const user = userEvent.setup();
    renderWithI18n(<SidebarProvider><SidebarTrigger /><Sidebar collapsible="icon">Navigation</Sidebar></SidebarProvider>);
    const trigger = screen.getByRole("button", { name: "Toggle left sidebar" });
    const targetId = trigger.getAttribute("aria-controls");
    expect(targetId).toBeTruthy();
    expect(document.getElementById(targetId!)).toHaveTextContent("Navigation");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-controls", targetId);
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("resizes with the keyboard, clamps to bounds, persists, and retains focus", async () => {
    const user = userEvent.setup();
    const { container } = renderWithI18n(<SidebarProvider><Sidebar><SidebarRail /></Sidebar></SidebarProvider>);
    const rail = screen.getByRole("separator", { name: "Resize sidebar" });
    await user.tab();
    expect(rail).toHaveFocus();
    expect(rail).toHaveAttribute("aria-orientation", "vertical");
    expect(rail).toHaveAttribute("aria-valuemin", "232");
    expect(rail).toHaveAttribute("aria-valuemax", "400");
    expect(rail).toHaveAttribute("aria-valuenow", "276");
    await user.keyboard("{ArrowRight}");
    expect(rail).toHaveAttribute("aria-valuenow", "286");
    expect(localStorage.getItem("sidebar_width")).toBe("286");
    await user.keyboard("{End}{ArrowRight}");
    expect(rail).toHaveAttribute("aria-valuenow", "400");
    await user.keyboard("{Home}{ArrowLeft}");
    expect(rail).toHaveAttribute("aria-valuenow", "232");
    expect(container.querySelector<HTMLElement>("[data-slot='sidebar-wrapper']")!.style.getPropertyValue("--sidebar-width")).toBe("232px");
    expect(rail).toHaveFocus();
  });

  it("reverses arrow resize direction for a right sidebar", () => {
    renderWithI18n(<SidebarProvider><Sidebar side="right"><SidebarRail /></Sidebar></SidebarProvider>);
    const rail = screen.getByRole("separator", { name: "Resize sidebar" });
    fireEvent.keyDown(rail, { key: "ArrowLeft" });
    expect(rail).toHaveAttribute("aria-valuenow", "286");
    fireEvent.keyDown(rail, { key: "ArrowRight" });
    expect(rail).toHaveAttribute("aria-valuenow", "276");
  });

  it.each([276, 320])("reveals the selected %i pixel width from a collapsed icon rail", async (width) => {
    const user = userEvent.setup();
    const { container } = renderWithI18n(<SidebarProvider defaultOpen={false}>
      <SidebarTrigger />
      <Sidebar collapsible="icon">
        <DropdownMenu>
          <DropdownMenuTrigger>Sidebar settings</DropdownMenuTrigger>
          <DropdownMenuContent><SidebarWidthOptions /></DropdownMenuContent>
        </DropdownMenu>
      </Sidebar>
    </SidebarProvider>);
    const trigger = screen.getByRole("button", { name: "Toggle left sidebar" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("button", { name: "Sidebar settings" }));
    await user.click(await screen.findByRole("menuitemradio", { name: `${width} pixels` }));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector('[data-slot="sidebar-wrapper"]')).toHaveStyle({ "--sidebar-width": `${width}px` });
    expect(localStorage.getItem("sidebar_width")).toBe(String(width));
  });

  it("opens a localized compact drawer with an explicit close and returns focus", async () => {
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    renderWithI18n(<SidebarProvider defaultOpen={false}><SidebarTrigger /><Sidebar><a href="#content">工作</a><SidebarRail /></Sidebar></SidebarProvider>, { locale: "zh-Hans" });
    const trigger = screen.getByRole("button", { name: "切换左侧边栏" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    const drawer = await screen.findByRole("dialog", { name: "应用导航" });
    expect(drawer).toHaveAccessibleDescription("切换页面和工作空间。");
    expect(drawer.id).toBe(trigger.getAttribute("aria-controls"));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(drawer).queryByRole("separator")).toBeNull();
    await user.click(within(drawer).getByRole("button", { name: "关闭左侧边栏" }));
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("preserves Escape dismissal and the requested compact initial focus", async () => {
    vi.stubGlobal("innerWidth", 390);
    const user = userEvent.setup();
    renderWithI18n(<SidebarProvider><SidebarTrigger /><Sidebar compactInitialFocus={() => document.getElementById("sidebar-action")}>
      <button id="sidebar-action" type="button">Resume work</button>
    </Sidebar></SidebarProvider>);
    const trigger = screen.getByRole("button", { name: "Toggle left sidebar" });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("button", { name: "Resume work" })).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
