import { useT } from "@multica/views/i18n";
import type { SettingsGuideTab } from "@multica/views/settings";
import { AppWindow, Cpu, Download, Network, Palette, Sparkles, type LucideIcon } from "lucide-react";

export type DesktopSettingsId = "appearance" | "daemon" | "ai-services" | "server" | "updates" | "behavior";
type DesktopSettingsEntry = Omit<SettingsGuideTab, "value"> & { value: DesktopSettingsId; icon: LucideIcon };

/** One platform-owned directory serves both settings and contextual help. */
export function useDesktopSettingsDirectory(): readonly DesktopSettingsEntry[] {
  const { t } = useT("settings");
  const os = window.desktopAPI?.appInfo?.os;
  const tabs: DesktopSettingsEntry[] = [
    { value: "appearance", label: t(($) => $.desktop.tabs.appearance), icon: Palette, guide: { variant: "appearance" } },
    { value: "daemon", label: t(($) => $.desktop.tabs.daemon), icon: Cpu, guide: { variant: "daemon" } },
    { value: "ai-services", label: t(($) => $.desktop.tabs.ai_services), icon: Sparkles, guide: { variant: "ai-services" } },
    { value: "server", label: t(($) => $.desktop.tabs.server), icon: Network, guide: { variant: "server" } },
    { value: "updates", label: t(($) => $.desktop.tabs.updates), icon: Download, guide: { variant: "updates" } },
  ];
  if (os === "windows" || os === "linux") {
    tabs.push({ value: "behavior", label: t(($) => $.desktop.tabs.behavior), icon: AppWindow, guide: { variant: "behavior" } });
  }
  return tabs;
}
