import type { ComponentProps } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "@multica/views/locales";
import type { SettingsPage } from "@multica/views/settings";

const settingsPage = vi.fn<(props: ComponentProps<typeof SettingsPage>) => null>(() => null);

vi.mock("@multica/views/settings", () => ({
  SettingsPage: (props: ComponentProps<typeof SettingsPage>) => settingsPage(props),
}));
vi.mock("./daemon-settings-tab", () => ({ DaemonSettingsTab: () => null }));
vi.mock("./ai-services-settings-tab", () => ({ AIServicesSettingsTab: () => null }));
vi.mock("./updates-settings-tab", () => ({ UpdatesSettingsTab: () => null }));
vi.mock("./runtime-config-settings-tab", () => ({ RuntimeConfigSettingsTab: () => null }));
vi.mock("./desktop-behavior-settings-tab", () => ({ DesktopBehaviorSettingsTab: () => null }));
vi.mock("./appearance-settings-tab", () => ({ AppearanceSettingsTab: () => null }));

import { DesktopSettingsRoute } from "./desktop-settings-route";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  settingsPage.mockClear();
});

describe("DesktopSettingsRoute", () => {
  it.each([
    ["macos", ["appearance", "daemon", "ai-services", "server", "updates"]],
    ["windows", ["appearance", "daemon", "ai-services", "server", "updates", "behavior"]],
    ["linux", ["appearance", "daemon", "ai-services", "server", "updates", "behavior"]],
    ["unknown", ["appearance", "daemon", "ai-services", "server", "updates"]],
  ])("registers only the settings supported by %s", (os, expectedTabs) => {
    vi.stubGlobal("desktopAPI", { appInfo: { os, version: "0.1.0" } });

    render(
      <I18nProvider locale="en" resources={RESOURCES}>
        <DesktopSettingsRoute />
      </I18nProvider>,
    );

    const props = settingsPage.mock.lastCall?.[0];
    expect(props?.extraDesktopTabs?.map((tab) => tab.value)).toEqual(expectedTabs);
    expect(props?.extraDesktopTabs?.map((tab) => tab.guide?.variant)).toEqual(expectedTabs);
    expect(props?.extraDesktopTabs?.every((tab) => typeof tab.content === "function")).toBe(true);
  });

  it.each([
    ["en", "Server connection", "Appearance"],
    ["zh-Hans", "服务器连接", "外观"],
  ] as const)("localizes desktop destinations in %s", (locale, label, appearanceLabel) => {
    vi.stubGlobal("desktopAPI", { appInfo: { os: "macos", version: "0.1.0" } });

    render(
      <I18nProvider locale={locale} resources={RESOURCES}>
        <DesktopSettingsRoute />
      </I18nProvider>,
    );

    const props = settingsPage.mock.lastCall?.[0];
    expect(props?.extraDesktopTabs?.find((tab) => tab.value === "server")?.label).toBe(label);
    expect(props?.extraDesktopTabs?.find((tab) => tab.value === "appearance")?.label).toBe(appearanceLabel);
  });
});
