/** Stable menu identities, independent of routes, labels and workspace data. */
export const SIDEBAR_ENTRY_IDS = [
  "chat", "myIssues", "issues", "projects", "agents", "collaboration",
  "iterations", "triage", "squads", "autopilots", "skills", "mcp",
  "runtimes", "marketplace", "usage",
] as const;

export type SidebarEntryId = (typeof SIDEBAR_ENTRY_IDS)[number];
export type SidebarNavigationMode = "simple" | "full";
export interface SidebarNavigationPreferences {
  mode: SidebarNavigationMode;
  pinnedEntryIds: readonly SidebarEntryId[];
  simpleModeHintSeen: boolean;
}

export const DEFAULT_SIDEBAR_NAVIGATION: SidebarNavigationPreferences = {
  mode: "simple",
  pinnedEntryIds: ["chat", "myIssues", "projects", "agents", "collaboration"],
  simpleModeHintSeen: false,
};

function isSidebarEntryId(value: unknown): value is SidebarEntryId {
  return SIDEBAR_ENTRY_IDS.some((id) => id === value);
}

export function normalizeSidebarNavigation(value: unknown): SidebarNavigationPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_SIDEBAR_NAVIGATION;
  const savedMode = "mode" in value && (value.mode === "simple" || value.mode === "full") ? value.mode : undefined;
  const mode = savedMode ?? DEFAULT_SIDEBAR_NAVIGATION.mode;
  const simpleModeHintSeen = "simpleModeHintSeen" in value && typeof value.simpleModeHintSeen === "boolean"
    ? value.simpleModeHintSeen
    : savedMode === "full";
  const storedEntries = "pinnedEntryIds" in value && Array.isArray(value.pinnedEntryIds) ? value.pinnedEntryIds : DEFAULT_SIDEBAR_NAVIGATION.pinnedEntryIds;
  const pinnedEntryIds = [...new Set(storedEntries.filter(isSidebarEntryId))];
  if (!pinnedEntryIds.includes("myIssues")) pinnedEntryIds.push("myIssues");
  return { mode, pinnedEntryIds, simpleModeHintSeen };
}

/** Empty base URL is a valid same-origin Web server; session/workspace are not owners. */
export function sidebarNavigationOwner(baseUrl: string | null | undefined, userId: string | null | undefined): string | null {
  return typeof baseUrl === "string" && userId?.trim() ? JSON.stringify([baseUrl, userId]) : null;
}
