import { paths, parseAccountPath } from "@multica/core/paths";
import type { SidebarEntryId } from "@multica/core/navigation";

// Nav items reference WorkspacePaths method names so they can be resolved
// against the current workspace slug at render time (see AppSidebar body).
// Only parameterless paths are valid nav destinations.
export type NavKey =
  | "iterations"
  | "triage"
  | "inbox"
  | "myIssues"
  | "issues"
  | "projects"
  | "autopilots"
  | "agents"
  | "squads"
  | "usage"
  | "runtimes"
  | "skills"
  | "marketplace"
  | "mcp"
  | "settings";

// Static schema (key only) — labels resolved at render via useT("layout"),
// icons derived from the destination path via routeIconForPath.
export type NavLabelKey =
  | "iterations"
  | "triage"
  | "inbox"
  | "my_issues"
  | "issues"
  | "projects"
  | "autopilots"
  | "agents"
  | "squads"
  | "usage"
  | "runtimes"
  | "skills"
  | "marketplace"
  | "mcp"
  | "settings";

// Nav icons are NOT declared here: they are derived from each item's
// destination path at render time, so the sidebar and the desktop tab bar
// always agree. See route-icon-components.tsx.
export type NavItem = { key: NavKey; labelKey: NavLabelKey };

export const personalNav: NavItem[] = [
  { key: "myIssues", labelKey: "my_issues" },
];

export const workNav: NavItem[] = [
  { key: "issues", labelKey: "issues" },
  { key: "projects", labelKey: "projects" },
  { key: "iterations", labelKey: "iterations" },
  { key: "triage", labelKey: "triage" },
];

export const aiTeamNav: NavItem[] = [
  { key: "agents", labelKey: "agents" },
  { key: "squads", labelKey: "squads" },
  { key: "autopilots", labelKey: "autopilots" },
];

export const resourceNav: NavItem[] = [
  { key: "skills", labelKey: "skills" },
  { key: "mcp", labelKey: "mcp" },
  { key: "runtimes", labelKey: "runtimes" },
  { key: "marketplace", labelKey: "marketplace" },
];

// Analytics and Settings live in the footer, outside SidebarContent's scroll
// area: enough pins overflow the nav, and Settings has to stay one click away
// instead of being scrolled off the bottom.
export const bottomNav: NavItem[] = [
  { key: "usage", labelKey: "usage" },
  { key: "settings", labelKey: "settings" },
];

export const commonNav = [
  ...personalNav.filter((item) => item.key === "myIssues"),
  ...workNav.filter((item) => item.key === "issues" || item.key === "projects"),
  ...aiTeamNav.filter((item) => item.key === "agents"),
];

export type SidebarContextMode = "workspace" | "collaboration" | "inbox" | "knowledge" | "help";

/** Resolves which primary navigation context owns the active route. */
export function resolveSidebarContext(path: string): SidebarContextMode {
  const account = parseAccountPath(path);
  if (!account) return "workspace";
  if (account.help) return "help";
  if (account.view === "inbox" || account.view === "notifications") return "inbox";
  if (account.view === "knowledge") return "knowledge";
  if (account.administration) return "workspace";
  return "collaboration";
}

export function isRailOnlySidebarContext(mode: SidebarContextMode): boolean {
  return mode === "inbox" || mode === "knowledge" || mode === "help";
}

export type SidebarEntryAvailability = "available" | "unavailable" | "unknown";
export interface SidebarCapabilitySnapshot {
  hasWorkspace: boolean;
  iterationEnabled?: boolean;
  triageEnabled?: boolean;
}
export type SidebarNavigationGroup = "daily" | "ai" | "resources" | "analytics";
type Entry = { id: SidebarEntryId; labelKey: NavLabelKey | "chat"; group: SidebarNavigationGroup; keywords: readonly string[] };
export const SIDEBAR_NAVIGATION_ENTRIES = {
  chat: { id: "chat", labelKey: "chat", group: "daily", keywords: ["chat", "ai chat"] },
  myIssues: { id: "myIssues", labelKey: "my_issues", group: "daily", keywords: ["my issues", "my tasks"] },
  issues: { id: "issues", labelKey: "issues", group: "daily", keywords: ["issues", "tasks"] },
  projects: { id: "projects", labelKey: "projects", group: "daily", keywords: ["projects"] },
  iterations: { id: "iterations", labelKey: "iterations", group: "daily", keywords: ["iterations"] },
  triage: { id: "triage", labelKey: "triage", group: "daily", keywords: ["triage"] },
  agents: { id: "agents", labelKey: "agents", group: "ai", keywords: ["agents"] },
  squads: { id: "squads", labelKey: "squads", group: "ai", keywords: ["squads", "ai squads"] },
  autopilots: { id: "autopilots", labelKey: "autopilots", group: "ai", keywords: ["autopilot", "automation"] },
  skills: { id: "skills", labelKey: "skills", group: "resources", keywords: ["skills"] },
  mcp: { id: "mcp", labelKey: "mcp", group: "resources", keywords: ["mcp"] },
  runtimes: { id: "runtimes", labelKey: "runtimes", group: "resources", keywords: ["runtimes"] },
  marketplace: { id: "marketplace", labelKey: "marketplace", group: "resources", keywords: ["marketplace", "capability market"] },
  usage: { id: "usage", labelKey: "usage", group: "analytics", keywords: ["analytics", "usage", "statistics"] },
} as const satisfies Record<SidebarEntryId, Entry>;

export function sidebarEntryAvailability(id: SidebarEntryId, capabilities: SidebarCapabilitySnapshot): SidebarEntryAvailability {
  if (!capabilities.hasWorkspace) return "unavailable";
  const enabled = id === "iterations" ? capabilities.iterationEnabled : id === "triage" ? capabilities.triageEnabled : true;
  return enabled === undefined ? "unknown" : enabled ? "available" : "unavailable";
}
export function sidebarEntryHref(id: SidebarEntryId, slug: string | null): string | null {
  return slug === null ? null : paths.workspace(slug)[id]();
}
export function currentSidebarEntry(path: string, slug: string | null): SidebarEntryId | null {
  if (parseAccountPath(path)) return null;
  const pathname = path.split(/[?#]/)[0]!;
  for (const entry of Object.values(SIDEBAR_NAVIGATION_ENTRIES)) {
    const href = sidebarEntryHref(entry.id, slug);
    if (href && (pathname === href || pathname.startsWith(href + "/"))) return entry.id;
  }
  return null;
}
export function sidebarMoreIsActive(path: string, slug: string | null, pinned: readonly SidebarEntryId[]): boolean {
  const current = currentSidebarEntry(path, slug);
  return current !== null && !pinned.includes(current);
}
