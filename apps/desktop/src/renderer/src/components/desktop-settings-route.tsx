import type { ReactNode } from "react";
import { useDesktopSettingsDirectory, type DesktopSettingsId } from "./desktop-settings-directory";
import { SettingsPage } from "@multica/views/settings";
import { DaemonSettingsTab } from "./daemon-settings-tab";
import { UpdatesSettingsTab } from "./updates-settings-tab";
import { RuntimeConfigSettingsTab } from "./runtime-config-settings-tab";
import { DesktopBehaviorSettingsTab } from "./desktop-behavior-settings-tab";
import { AIServicesSettingsTab } from "./ai-services-settings-tab";
import { AppearanceSettingsTab } from "./appearance-settings-tab";

/**
 * Wraps `SettingsPage` so the desktop-only extra tabs can pull their labels
 * from i18n. The route element has to be a component (not a literal JSX
 * value) for `useT` to run.
 */
export function DesktopSettingsRoute() {
  const tabs = useDesktopSettingsDirectory();
  const content: Record<DesktopSettingsId, (introduction: ReactNode) => ReactNode> = {
    appearance: (introduction) => <AppearanceSettingsTab introduction={introduction} />,
    daemon: (introduction) => <DaemonSettingsTab introduction={introduction} />,
    "ai-services": (introduction) => <AIServicesSettingsTab introduction={introduction} />,
    server: (introduction) => <RuntimeConfigSettingsTab introduction={introduction} />,
    updates: (introduction) => <UpdatesSettingsTab introduction={introduction} />,
    behavior: (introduction) => <DesktopBehaviorSettingsTab introduction={introduction} />,
  };
  return <SettingsPage extraDesktopTabs={tabs.map((tab) => ({ ...tab, content: content[tab.value] }))} />;
}
