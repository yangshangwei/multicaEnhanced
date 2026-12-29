import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "@multica/views/locales";

const mocks = vi.hoisted(() => ({
  skin: "graphite",
  theme: "system",
  resolvedTheme: "dark",
  setSkin: vi.fn<(skin: string) => Promise<void>>(),
  setTheme: vi.fn(),
  saved: vi.fn(),
}));

vi.mock("../platform/desktop-appearance-provider", () => ({
  useDesktopAppearance: () => ({ skin: mocks.skin, setSkin: mocks.setSkin }),
}));
vi.mock("@multica/ui/components/common/theme-provider", () => ({
  useTheme: () => ({ theme: mocks.theme, resolvedTheme: mocks.resolvedTheme, setTheme: mocks.setTheme }),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.saved } }));

import { AppearanceSettingsTab } from "./appearance-settings-tab";

function renderTab(locale: "en" | "zh-Hans" = "en") {
  return render(<I18nProvider locale={locale} resources={RESOURCES}><AppearanceSettingsTab /></I18nProvider>);
}

beforeEach(() => {
  mocks.skin = "graphite";
  mocks.theme = "system";
  mocks.resolvedTheme = "dark";
  mocks.setSkin.mockReset().mockResolvedValue(undefined);
  mocks.setTheme.mockReset();
  mocks.saved.mockReset();
});
afterEach(cleanup);

describe("AppearanceSettingsTab", () => {
  it("exposes spatial and classic skin radios and the independent system color mode", () => {
    renderTab("zh-Hans");
    expect(screen.getByRole("group", { name: "皮肤" })).toBeInTheDocument();
    expect(screen.getByText("次世代空间系")).toBeInTheDocument();
    expect(screen.getByText("经典系")).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(12);
    expect(screen.getByRole("radio", { name: "石墨 Graphite" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "棱镜白昼空间 Prism" })).toHaveAccessibleDescription("日间冰晶光学玻璃，夜间苍穹光波导折射。");
    expect(screen.getByRole("radio", { name: "柔和空间 Soft Spatial" })).toHaveAccessibleDescription("珍珠灰陶瓷表面、柔和环境光与轻盈圆角，浅色和深色都保留清晰层次。");
    expect(screen.getByRole("radio", { name: "暖纸 Paper" })).toHaveAccessibleDescription("温暖纸色与陶土点缀，阅读舒适。");
    expect(screen.getByRole("combobox", { name: "明暗模式" })).toHaveTextContent("跟随系统");
    expect(screen.getByText(/窗口不会透出桌面壁纸/)).toBeInTheDocument();
  });

  it("renders dual-polarity spatial stages distinct from flat classic previews", () => {
    const { container } = renderTab("zh-Hans");
    expect(container.querySelectorAll("[data-skin-stage]")).toHaveLength(7);
    expect(container.querySelectorAll('[data-polarity="night"]')).toHaveLength(7);
    expect(container.querySelectorAll('[data-polarity="day"]')).toHaveLength(7);
    expect(screen.getByText("光学玻璃 · 昼夜双态")).toBeInTheDocument();
    expect(screen.getByText("实色扁平 · 纯净阅读")).toBeInTheDocument();
    expect(screen.getByText("光学折射")).toBeInTheDocument();
  });

  it("waits for persistence before confirming a skin change and keeps the focused radio enabled", async () => {
    let finish!: () => void;
    mocks.setSkin.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    renderTab();
    const softSpatial = screen.getByRole("radio", { name: "Soft Spatial" });
    expect(softSpatial).toHaveAccessibleDescription("Pearl-gray surfaces, soft ambient light, and generous rounded corners in both color modes.");
    softSpatial.focus();
    fireEvent.click(softSpatial);
    expect(mocks.setSkin).toHaveBeenCalledWith("soft-spatial");
    expect(mocks.setTheme).not.toHaveBeenCalled();
    expect(mocks.saved).not.toHaveBeenCalled();
    expect(softSpatial).not.toBeDisabled();
    expect(softSpatial).toHaveAttribute("aria-disabled", "true");
    expect(softSpatial).toHaveFocus();
    fireEvent.click(screen.getByRole("radio", { name: "Nord" }));
    expect(mocks.setSkin).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(mocks.saved).toHaveBeenCalledTimes(1);
  });

  it("announces failed persistence and allows retry without claiming success", async () => {
    mocks.setSkin.mockRejectedValueOnce(new Error("disk full"));
    renderTab();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Could not save the skin"));
    expect(mocks.saved).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "Graphite" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    await waitFor(() => expect(mocks.saved).toHaveBeenCalledTimes(1));
    expect(mocks.setSkin).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).not.toHaveTextContent("Could not save");
  });

  it("changes color mode through the shared theme consumer without writing the skin", async () => {
    renderTab();
    fireEvent.click(screen.getByRole("combobox", { name: "Color mode" }));
    const option = await screen.findByRole("option", { name: "Light" });
    fireEvent.mouseMove(option);
    fireEvent.click(option);
    expect(mocks.setTheme).toHaveBeenCalledWith("light");
    expect(mocks.setSkin).not.toHaveBeenCalled();
    expect(mocks.saved).not.toHaveBeenCalled();
  });
});
