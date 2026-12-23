import { lazy, useMemo } from "react";
import type { PersonalSettingsExtraTab } from "@multica/views/layout";
import { useDesktopSettingsDirectory, type DesktopSettingsId } from "./desktop-settings-directory";

// Every desktop machine-level settings tab is dynamically imported so opening
// the main shell never pulls heavy settings tabs into the renderer entry chunk.
const LazyAppearanceSettingsTab = lazy(() =>
  import("./appearance-settings-tab").then((m) => ({ default: m.AppearanceSettingsTab })),
);
const LazyDaemonSettingsTab = lazy(() =>
  import("./daemon-settings-tab").then((m) => ({ default: m.DaemonSettingsTab })),
);
const LazyAIServicesSettingsTab = lazy(() =>
  import("./ai-services-settings-tab").then((m) => ({ default: m.AIServicesSettingsTab })),
);
const LazyRuntimeConfigSettingsTab = lazy(() =>
  import("./runtime-config-settings-tab").then((m) => ({ default: m.RuntimeConfigSettingsTab })),
);
const LazyUpdatesSettingsTab = lazy(() =>
  import("./updates-settings-tab").then((m) => ({ default: m.UpdatesSettingsTab })),
);
const LazyDesktopBehaviorSettingsTab = lazy(() =>
  import("./desktop-behavior-settings-tab").then((m) => ({ default: m.DesktopBehaviorSettingsTab })),
);

const DESKTOP_PERSONAL_TAB_CONTENT: Record<DesktopSettingsId, PersonalSettingsExtraTab["content"]> = {
  appearance: (introduction) => <LazyAppearanceSettingsTab introduction={introduction} />,
  daemon: (introduction) => <LazyDaemonSettingsTab introduction={introduction} />,
  "ai-services": (introduction) => <LazyAIServicesSettingsTab introduction={introduction} />,
  server: (introduction) => <LazyRuntimeConfigSettingsTab introduction={introduction} />,
  updates: (introduction) => <LazyUpdatesSettingsTab introduction={introduction} />,
  behavior: (introduction) => <LazyDesktopBehaviorSettingsTab introduction={introduction} />,
};

export function useDesktopPersonalSettingsTabs(): readonly PersonalSettingsExtraTab[] {
  const directory = useDesktopSettingsDirectory();
  return useMemo(
    () =>
      directory.map((entry) => ({
        value: entry.value,
        label: entry.label,
        icon: entry.icon,
        content: DESKTOP_PERSONAL_TAB_CONTENT[entry.value],
      })),
    [directory],
  );
}
