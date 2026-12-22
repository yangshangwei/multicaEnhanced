import type { ComponentType } from "react";
import {
  Bell,
  Inbox,
  Blocks,
  CircleDot,
  Repeat,
  CreditCard,
  FolderGit2,
  Key,
  Keyboard,
  Plug,
  Settings,
  SlidersHorizontal,
  Tag,
  User,
  Users,
  Zap,
} from "lucide-react";
import {
  BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG,
  PLUGINS_V1_FLAG,
} from "@multica/core/feature-flags";
import type enSettings from "../../locales/en/settings.json";

type SettingsPage = (typeof enSettings)["page"];

/** i18n key under `page.tabs` naming a static nav item. */
export type SettingsTabKey = keyof SettingsPage["tabs"];
/** i18n key under `page.groups` naming a nav group heading. */
export type SettingsNavGroupId = keyof SettingsPage["groups"];

/**
 * Nav-relevant subset of a platform-injected settings tab. `ExtraSettingsTab`
 * in settings-page.tsx satisfies this structurally (it adds `content`); the
 * narrower shape keeps the filtering logic free of React nodes.
 */
export interface SettingsGuideTab {
  value: string;
  label: string;
  guide?: { variant: string; label?: string };
}

export interface InjectedSettingsTab extends SettingsGuideTab {
  icon: ComponentType<{ className?: string }>;
}

/** A nav item from the shared IA, before feature-flag filtering. */
interface StaticNavItem {
  /** i18n key under `page.tabs`. */
  key: SettingsTabKey;
  /** `?tab=` value; defaults to `key`. */
  value?: string;
  icon: ComponentType<{ className?: string }>;
  /** Feature flag that must be enabled for the item to appear. */
  flag?: string;
}

export interface SettingsNavGroupDef {
  id: SettingsNavGroupId;
  items: readonly StaticNavItem[];
}

/** A nav entry after flag filtering, ready to render. */
export type SettingsNavEntry =
  | {
      kind: "static";
      /** `?tab=` value — the Tabs trigger value. */
      value: string;
      tabKey: SettingsTabKey;
      icon: ComponentType<{ className?: string }>;
    }
  | {
      kind: "injected";
      value: string;
      /** Already localized by the injecting platform. */
      label: string;
      icon: ComponentType<{ className?: string }>;
    };

export interface SettingsNavGroup {
  id: SettingsNavGroupId;
  items: readonly SettingsNavEntry[];
}

// Settings IA: account-level preferences first, then workspace administration,
// issue-model configuration, external connections, and desktop app settings.
// Group and item order is part of the design contract — do not reorder casually.
// `value ?? key` keeps every historical `?tab=` URL stable, including the
// backend-driven GitHub App callback (`/settings?tab=github` is redirected
// to Integrations through resolveSettingsTab).
export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroupDef[] = [
  {
    id: "account",
    items: [
      { key: "profile", icon: User },
      { key: "preferences", icon: SlidersHorizontal },
      { key: "notifications", icon: Bell },
      { key: "shortcuts", icon: Keyboard },
      { key: "tokens", icon: Key },
    ],
  },
  {
    id: "workspace",
    items: [
      { key: "general", value: "workspace", icon: Settings },
      { key: "members", icon: Users },
      { key: "labels", icon: Tag },
      { key: "triage", icon: Inbox },
      { key: "iterations", icon: Repeat },
      {
        key: "billing",
        icon: CreditCard,
        flag: BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG,
      },
    ],
  },
  {
    id: "issue",
    items: [
      { key: "issue_statuses", value: "issue-statuses", icon: CircleDot },
      { key: "properties", icon: SlidersHorizontal },
      { key: "quick_actions", value: "quick-actions", icon: Zap },
    ],
  },
  {
    id: "connections",
    items: [
      { key: "repositories", icon: FolderGit2 },
      { key: "integrations", icon: Plug },
      { key: "plugins", icon: Blocks, flag: PLUGINS_V1_FLAG },
    ],
  },
  { id: "desktop", items: [] },
];

/**
 * Resolve the visible nav groups: drop flag-gated items, append
 * platform-injected tabs to the desktop group, and drop groups left with no
 * items at all (a heading with nothing under it reads as a bug, not an
 * empty state). The desktop group is only visible on platforms that inject tabs.
 */
export function visibleSettingsNavGroups(
  defs: readonly SettingsNavGroupDef[],
  flags: Readonly<Record<string, boolean>>,
  injectedDesktopTabs?: readonly InjectedSettingsTab[],
): SettingsNavGroup[] {
  return defs
    .map((group) => {
      const items: SettingsNavEntry[] = group.items
        .filter((item) => item.flag === undefined || flags[item.flag] === true)
        .map((item) => ({
          kind: "static" as const,
          value: item.value ?? item.key,
          tabKey: item.key,
          icon: item.icon,
        }));
      if (group.id === "desktop" && injectedDesktopTabs?.length) {
        items.push(
          ...injectedDesktopTabs.map((tab) => ({
            kind: "injected" as const,
            value: tab.value,
            label: tab.label,
            icon: tab.icon,
          })),
        );
      }
      return { id: group.id, items };
    })
    .filter((group) => group.items.length > 0);
}

// Backend-built GitHub/Lark callback URLs retain their historical tab values.
const LEGACY_WORKSPACE_TAB_REDIRECTS: Record<string, string> = {
  lark: "integrations",
  github: "integrations",
};

/** The page and contextual help resolve the same visible destination. */
export function resolveSettingsTab(
  requested: string | null,
  validTabs: ReadonlySet<string>,
  billingEnabled: boolean,
): string {
  const candidate = requested === "billing" && !billingEnabled
    ? "workspace"
    : requested ? LEGACY_WORKSPACE_TAB_REDIRECTS[requested] ?? requested : null;
  if (candidate && validTabs.has(candidate)) return candidate;
  return validTabs.has("workspace") ? "workspace" : "profile";
}

export function resolveSettingsGuideTab(
  requested: string | null,
  flags: Readonly<Record<string, boolean>>,
  injectedTabs: readonly SettingsGuideTab[] = [],
): { variant: string; label?: string } {
  const staticTabs = visibleSettingsNavGroups(SETTINGS_NAV_GROUPS, flags)
    .flatMap((group) => group.items.map((item) => item.value));
  const tab = resolveSettingsTab(requested, new Set([...staticTabs, ...injectedTabs.map((item) => item.value)]), flags[BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG] === true);
  if (staticTabs.includes(tab)) return { variant: tab };
  const injected = injectedTabs.find((item) => item.value === tab);
  return injected?.guide
    ? { variant: injected.guide.variant, label: injected.guide.label ?? injected.label }
    : { variant: "overview" };
}
