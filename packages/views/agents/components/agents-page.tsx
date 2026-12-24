"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  Lock,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import type {
  Agent,
  AgentRuntime,
  MemberWithUser,
} from "@multica/core/types";
import {
  AGENT_CATEGORY_PRESET_ORDER,
  buildAgentRoleMetadata,
  getAgentCategory,
  buildAgentSquadMemberships,
  resolveAgentRole,
  resolveAgentDirectoryCategory,
  type AgentDirectoryCategory,
  type AgentRoleMetadata,
  type AgentSquadMembership,
  type AgentActivity,
  agentRunCounts30dOptions,
  effectiveAccessScope,
  isAgentRuntimeBound,
  useWorkspaceActivityMap,
  useWorkspacePresenceMap,
  type AgentPresenceDetail,
} from "@multica/core/agents";
import {
  type AgentListFilters,
  useAgentsViewStore,
  AGENT_DEFAULT_HIDDEN_COLUMNS,
  AGENT_SCOPES,
  type AgentColumnKey,
  type AgentsScope,
  type AgentSortField,
} from "@multica/core/agents/stores";
import { useAuthStore } from "@multica/core/auth";
import { agentApprovalListOptions } from "@multica/core/agent-approvals";
import { useWorkspaceId } from "@multica/core/hooks";
import { DOCS_SLUGS } from "@multica/core/docs";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  agentListOptions,
  memberListOptions,
  squadListOptions,
  squadMembersOptions,
} from "@multica/core/workspace/queries";
import { runtimeDisplayLabel, runtimeListOptions } from "@multica/core/runtimes";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  LIST_GRID_BOTTOM_CLEARANCE,
  ListGrid,
  ListGridBody,
  ListGridCell,
  ListGridHeader,
  ListGridHeaderCell,
  ListGridRow,
  type ListGridSortDirection,
} from "@multica/ui/components/ui/list-grid";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { AppLink, rowLinkInteractiveProps, useNavigation, useRowLink } from "../../navigation";
import { ActorAvatar } from "../../common/actor-avatar";
import { ProviderLogo } from "../../runtimes/components/provider-logo";
import {
  CollectionPageHeader,
  CollectionPageHeaderAction,
  CollectionPageState,
} from "../../layout/collection-page";
import { availabilityConfig } from "../presence";
import { AgentRowActions } from "./agent-row-actions";
import { AgentWelcome } from "./agent-welcome";
import { useRoleTemplates, useSquadTemplates } from "../create/use-role-templates";
import { AgentDiscoveryToolbar } from "./agent-discovery-toolbar";
import {
  AgentListToolbar,
  countActiveFilterDimensions,
} from "./agent-list-toolbar";
import { PageLoading } from "../../common/page-loading";
import { useT } from "../../i18n";
import { matchesPinyin } from "../../editor/extensions/pinyin-match";

// Column template — single source of truth for header, rows, and skeletons.
// Same conventions as the skills/autopilots lists (see list-grid.tsx):
// deterministic var-width tracks, two-zone responsiveness (≥@2xl WYSIWYG
// with min-width + horizontal-scroll escape valve; <@2xl static core set of
// selection + name + status, column toggles don't apply).
//
// Agents are identity-type entities (few, avatar + persona), so rows are
// the TWO-LINE form: avatar left, name + description right, 64px tall —
// the documented exception to the single-line management-list rule.
const GRID_COLS =
  "grid-cols-[0.75rem_1rem_minmax(120px,1fr)_var(--agc-status-mobile)_1.75rem_0.75rem] " +
  "@2xl:grid-cols-[0.75rem_1rem_minmax(200px,1fr)_15rem_var(--agc-status-desktop)_var(--agc-owner)_var(--agc-access)_var(--agc-runtime)_var(--agc-lastactive)_var(--agc-runs)_var(--agc-model)_var(--agc-created)_1.75rem_0.75rem]";

// Two-line rows; the virtualizer's fixed-size contract.
const ROW_HEIGHT = 64;

// Single source for hideable column widths: track vars and the grid's
// min-width derive from the same numbers.
const COLUMN_WIDTHS: Record<AgentColumnKey, number> = {
  // Sized for the worst case "Online · 2 tasks" (~140px incl. padding);
  // idle rows show only the dot + label and leave some in-track slack.
  status: 144,
  owner: 144,
  // Fits the longest label "Specific people" (~120px incl. padding).
  access: 132,
  runtime: 144,
  lastActive: 120,
  runs: 88,
  model: 120,
  created: 104,
};

// Fixed tracks: edges 24, checkbox 16, name min 200, squads 240, actions 28.
// Fourteen desktop tracks retain thirteen gaps, including hidden columns.
const FIXED_TRACKS_WIDTH = 508 + 13 * 12;

function columnTrackVars(
  isVisible: (key: AgentColumnKey) => boolean,
): React.CSSProperties {
  const width = (key: AgentColumnKey) =>
    isVisible(key) ? `${COLUMN_WIDTHS[key]}px` : "0px";
  const minWidth =
    FIXED_TRACKS_WIDTH +
    (Object.keys(COLUMN_WIDTHS) as AgentColumnKey[]).reduce(
      (sum, key) => sum + (isVisible(key) ? COLUMN_WIDTHS[key] : 0),
      0,
    );
  return {
    "--agc-status-mobile": isVisible("status") ? "96px" : "0px",
    "--agc-status-desktop": width("status"),
    "--agc-owner": width("owner"),
    "--agc-access": width("access"),
    "--agc-runtime": width("runtime"),
    "--agc-lastactive": width("lastActive"),
    "--agc-runs": width("runs"),
    "--agc-model": width("model"),
    "--agc-created": width("created"),
    "--agc-minw": `${minWidth}px`,
  } as React.CSSProperties;
}

export interface AgentListRow {
  agent: Agent;
  runtime: AgentRuntime | null;
  presence: AgentPresenceDetail | null;
  activity: AgentActivity | null;
  runCount: number;
  /** Days since the last bucket with runs; null = nothing in the window. */
  lastActiveDays: number | null;
  owner: MemberWithUser | null;
  isOwnedByMe: boolean;
  canManage: boolean;
  category: AgentDirectoryCategory | null;
  role?: AgentRoleMetadata | null;
  squads?: readonly AgentSquadMembership[];
}

// Most recent activity bucket with runs, as "days ago" (0 = today).
// Day-granularity by design — derived from the same 30-day buckets the
// detail page charts, no extra API.
function lastActiveDaysAgo(activity: AgentActivity | null): number | null {
  if (!activity) return null;
  for (let i = activity.buckets.length - 1; i >= 0; i--) {
    const bucket = activity.buckets[i];
    if (bucket && bucket.total > 0) return activity.buckets.length - 1 - i;
  }
  return null;
}

function matchesAgentSearch(row: AgentListRow, query: string): boolean {
  if (!query) return true;
  const terms = [row.agent.name, row.agent.description, row.category?.name, getAgentCategory(row.agent), row.role?.title,
    ...(row.squads ?? []).map((squad) => squad.name)];
  return terms.some((term) => !!term && (
    term.toLowerCase().includes(query) || matchesPinyin(term, query)
  ));
}

/**
 * Pure row-filter predicate: returns true if the row matches all active
 * filter dimensions. Empty filter arrays are inactive (the row passes). The
 * `access` dimension derives its key via `effectiveAccessScope` so the column
 * and the filter share one derivation. Exported for testing — the page wires
 * it inside its `useMemo`.
 */
export function rowMatchesFilters(
  row: AgentListRow,
  filters: AgentListFilters,
  query: string,
): boolean {
  if (!matchesAgentSearch(row, query.trim().toLowerCase())) return false;
  if (filters.categories?.length && (!row.category || !filters.categories.includes(row.category.key))) return false;
  if (filters.squads?.length && !(row.squads ?? []).some((squad) => filters.squads.includes(squad.squadId))) return false;
  if (
    filters.availability.length > 0 &&
    (!row.presence || !filters.availability.includes(row.presence.availability))
  ) {
    return false;
  }
  if (
    filters.runtimes.length > 0 &&
    !filters.runtimes.includes(row.agent.runtime_id)
  ) {
    return false;
  }
  if (
    filters.owners.length > 0 &&
    (!row.agent.owner_id || !filters.owners.includes(row.agent.owner_id))
  ) {
    return false;
  }
  if (
    filters.models.length > 0 &&
    !filters.models.includes(row.agent.model)
  ) {
    return false;
  }
  if (
    filters.access.length > 0 &&
    !filters.access.includes(
      effectiveAccessScope(
        row.agent.permission_mode,
        row.agent.invocation_targets,
      ),
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Bulk-access dialog confirm-button enablement is centralized in
 * `@multica/core/agents` as `isAccessChangeReady` (MUL-3963). The dialog
 * consumes it; the picker also gates its internal Save button on the same
 * predicate (its own Save button is hidden via `hideFooter` in the bulk flow).
 */
import { isAccessChangeReady } from "@multica/core/agents";
import { AgentBatchToolbar } from "./agent-batch-toolbar";
export { isAccessChangeReady };

export interface AgentsPageProps {
  /** Desktop-only daemon wiring, currently unused by the list (kept for
   *  platform-layer compatibility; the runtime filter lists runtimes by
   *  name rather than grouped machines). */
  localDaemonId?: string | null;
  localMachineName?: string | null;
  hasLocalMachine?: boolean;
}

// ---------------------------------------------------------------------------
// Page header
// ---------------------------------------------------------------------------

function PageHeaderBar({
  totalCount,
  refreshing,
  onCreate,
  showCreate = true,
}: {
  totalCount: number;
  refreshing?: boolean;
  onCreate: () => void;
  showCreate?: boolean;
}) {
  const { t } = useT("agents");
  const paths = useWorkspacePaths();
  return (
    <CollectionPageHeader guide={{ id: "agents" }}
      icon={Bot}
      title={t(($) => $.page.title)}
      count={totalCount}
      refreshing={refreshing}
      description={t(($) => $.page.tagline)}
      learnMore={{
        href: paths.docsPage(DOCS_SLUGS.agents),
        label: t(($) => $.page.learn_more),
      }}
      actions={
        <>
          <ApprovalQueueAction />
          {showCreate && <CollectionPageHeaderAction
            icon={Plus}
            label={t(($) => $.page.new_agent)}
            variant="default"
            className="hover:bg-primary/90 active:bg-primary/85"
            onClick={onCreate}
          />}
        </>
      }
    />
  );
}

/**
 * The way into the approval queue, and the only place a person is told something
 * is waiting there.
 *
 * A request an Operator agent files is worthless if nobody sees it, so this counts
 * the waiting ones rather than only linking. The count query is the one the
 * (workspace_id, status, created_at DESC) index exists for, and it is shared with
 * the queue page's own cache entry, so opening the page from here costs no second
 * fetch. The button renders with or without a count: an empty queue still has to
 * be findable before the first request arrives.
 */
function ApprovalQueueAction() {
  const { t } = useT("agents");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const { data: waiting = [] } = useQuery(
    agentApprovalListOptions(wsId, "pending"),
  );
  const hasWaiting = waiting.length > 0;

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={t(($) => $.approvals.open_button)}
      className={cn(
        "h-8 w-8 gap-1.5 px-0 max-md:min-h-11 max-md:min-w-11 md:w-auto md:px-2.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        hasWaiting ? "text-foreground" : "text-muted-foreground",
      )}
      onClick={() => navigation.push(paths.agentApprovals())}
    >
      <ShieldCheck
        aria-hidden="true"
        className={cn("size-3.5", hasWaiting && "text-warning-foreground")}
      />
      <span className="hidden md:inline">{t(($) => $.approvals.open_button)}</span>
      {hasWaiting && (
        <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-warning/15 px-1.5 text-micro font-semibold tabular-nums text-warning-foreground">
          {waiting.length}
        </span>
      )}
    </Button>
  );
}

function ListError({
  onCreate,
  listError,
  onRetry,
}: {
  onCreate: () => void;
  listError: unknown;
  onRetry: () => void;
}) {
  const { t } = useT("agents");
  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <PageHeaderBar totalCount={0} onCreate={onCreate} />
      <CollectionPageState
        role="alert"
        tone="destructive"
        icon={AlertCircle}
        title={t(($) => $.page.list_load_failed)}
        description={
          listError instanceof Error
            ? listError.message
            : t(($) => $.page.list_load_failed_default)
        }
        actions={
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t(($) => $.page.try_again)}
          </Button>
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

function CheckboxCell({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <ListGridCell {...rowLinkInteractiveProps} className="justify-center px-0">
      <Checkbox
        aria-label={label}
        checked={checked}
        onCheckedChange={onToggle}
        className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 data-checked:opacity-100"
      />
    </ListGridCell>
  );
}

// Two-line identity cell: avatar left, name + description right. The
// documented exception to the single-line rule — agents are few and
// identity-rich, so this is the "team roster" form (GitHub org members,
// Slack member list).
function NameCell({ row, showOwner, showStatusDot }: { row: AgentListRow; showOwner: boolean; showStatusDot: boolean }) {
  const { t } = useT("agents");
  const paths = useWorkspacePaths();
  const { agent, isOwnedByMe } = row;
  const isArchived = !!agent.archived_at;
  const isPrivate = agent.visibility === "private";
  return (
    <ListGridCell className="gap-3">
      <ActorAvatar
        actorType="agent"
        actorId={agent.id}
        size="lg"
        className={`shrink-0 ${isArchived ? "opacity-50 grayscale" : ""}`}
        showStatusDot={showStatusDot}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <AppLink
            href={paths.agentDetail(agent.id)} newTabTitle={agent.name} {...rowLinkInteractiveProps}
            className={`min-w-0 truncate rounded-sm text-body font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              isArchived ? "text-muted-foreground" : ""
            }`}
          >
            {agent.name}
          </AppLink>
          {getAgentCategory(agent) && (
            <span title={getAgentCategory(agent)} className="hidden max-w-40 shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-micro text-muted-foreground @2xl:inline">
              {getAgentCategory(agent)}
            </span>
          )}
          {isPrivate && !isArchived && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span tabIndex={0} {...rowLinkInteractiveProps} aria-label={t(($) => $.visibility.private.tooltip)} className="shrink-0 rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Lock className="size-3" aria-hidden="true" />
                  </span>
                }
              />
              <TooltipContent>{t(($) => $.visibility.private.tooltip)}</TooltipContent>
            </Tooltip>
          )}
          {isOwnedByMe && showOwner && (
            <span className="shrink-0 rounded bg-muted px-1 text-micro font-medium text-muted-foreground">
              {t(($) => $.row.owned_by_you)}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
          {agent.description && <span className="min-w-0 flex-1 truncate" title={agent.description}>{agent.description}</span>}

        </div>
      </div>
    </ListGridCell>
  );
}

// Membership stays in its own stable column, independent of description length.
function SquadsCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const paths = useWorkspacePaths();
  const squads = row.squads ?? [];
  const remaining = squads.slice(2);
  const squadLink = (squad: AgentSquadMembership) => (
    <AppLink key={squad.squadId} href={paths.squadDetail(squad.squadId)} newTabTitle={squad.name}
      {...rowLinkInteractiveProps} title={squad.name}
      className="block min-w-0 truncate rounded-sm text-caption text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {squad.name}{squad.isLeader ? ` · ${t(($) => $.discovery.leader)}` : ""}
    </AppLink>
  );
  return (
    <ListGridCell className="hidden gap-2 @2xl:flex">
      {squads.length === 0 ? <span className="text-caption text-muted-foreground">—</span> : (
        <>
          <div className="min-w-0 flex-1 space-y-0.5">{squads.slice(0, 2).map(squadLink)}</div>
          {remaining.length > 0 && (
            <Popover>
              <PopoverTrigger render={
                <Button variant="ghost" size="sm" {...rowLinkInteractiveProps}
                  className="shrink-0 px-1.5 text-caption tabular-nums text-muted-foreground"
                  aria-label={t(($) => $.discovery.more_squads, { count: remaining.length })}>
                  +{remaining.length}
                </Button>
              } />
              <PopoverContent align="start" className="max-h-64 w-64 max-w-[calc(100vw-2rem)] overflow-y-auto p-3" {...rowLinkInteractiveProps}>
                <p className="mb-2 text-caption font-medium">{t(($) => $.columns.squads)}</p>
                <div className="space-y-2">{remaining.map(squadLink)}</div>
              </PopoverContent>
            </Popover>
          )}
        </>
      )}
    </ListGridCell>
  );
}

// Availability dot + label, with the workload folded in as a suffix
// ("Online · 2 tasks") — a 0-2 integer doesn't earn its own column.
function StatusCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const { agent, presence } = row;
  if (agent.archived_at) {
    return (
      <ListGridCell>
        <span className="text-caption text-muted-foreground">
          {t(($) => $.row.archived)}
        </span>
      </ListGridCell>
    );
  }
  if (!isAgentRuntimeBound(agent)) {
    return (
      <ListGridCell className="gap-1.5">
        <AlertCircle className="size-3.5 shrink-0 text-warning" />
        <span className="truncate text-caption text-warning-foreground">
          {t(($) => $.row.needs_runtime)}
        </span>
      </ListGridCell>
    );
  }
  if (!presence) {
    return (
      <ListGridCell>
        <span className="text-caption text-faint-foreground">—</span>
      </ListGridCell>
    );
  }
  const visual = availabilityConfig[presence.availability];
  const active = presence.runningCount + presence.queuedCount;
  return (
    <ListGridCell className="gap-1.5">
      <span className={`size-1.5 shrink-0 rounded-full ${visual.dotClass}`} />
      <span className={`truncate text-caption ${visual.textClass}`}>
        {t(($) => $.availability[presence.availability])}
        {active > 0 && (
          <span className="text-muted-foreground">
            {" · "}
            {t(($) => $.row.task_count, { count: active })}
          </span>
        )}
      </span>
    </ListGridCell>
  );
}

// Owner = the agent's owner_id, which is set to the creator at creation and
// never transferred (so owner ≡ creator). It carries management rights, so
// the column is "Owner", not "Created by".
function OwnerCell({ row }: { row: AgentListRow }) {
  const { agent, owner } = row;
  if (!agent.owner_id) {
    return (
      <ListGridCell className="hidden @2xl:flex">
        <span className="text-caption text-faint-foreground">—</span>
      </ListGridCell>
    );
  }
  return (
    <ListGridCell className="hidden gap-1.5 @2xl:flex">
      <ActorAvatar actorType="member" actorId={agent.owner_id} size="sm" />
      <span className="min-w-0 truncate text-caption text-muted-foreground">
        {owner?.name ?? agent.owner_id.slice(0, 8)}
      </span>
    </ListGridCell>
  );
}

// Effective access scope derived from permission_mode + invocation_targets
// (not the lossy derived `visibility`). Text label, not icon-only, so screen
// readers announce the scope.
export function AccessCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const scope = useMemo(
    () =>
      effectiveAccessScope(
        row.agent.permission_mode,
        row.agent.invocation_targets,
      ),
    [row.agent.permission_mode, row.agent.invocation_targets],
  );
  const label = t(($) =>
    scope === "workspace"
      ? $.access.scope_labels.workspace
      : scope === "specific-people"
        ? $.access.scope_labels.specific_people
        : $.access.scope_labels.owner_only,
  );
  return (
    <ListGridCell className="hidden @2xl:flex">
      <span className="min-w-0 truncate text-caption text-muted-foreground">
        {label}
      </span>
    </ListGridCell>
  );
}

function RuntimeCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  if (!isAgentRuntimeBound(row.agent)) {
    return (
      <ListGridCell className="hidden @2xl:flex">
        <span className="truncate text-caption text-warning-foreground">
          {t(($) => $.row.needs_runtime)}
        </span>
      </ListGridCell>
    );
  }
  const runtime = row.runtime;
  return (
    <ListGridCell className="hidden @2xl:flex">
      {runtime ? (
        // Provider mark before the label: scanning this column for "which of
        // these run on Codex" is a shape match, not a read.
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <ProviderLogo
            provider={runtime.provider}
            className="h-3.5 w-3.5 shrink-0"
          />
          <span className="min-w-0 truncate text-caption text-muted-foreground">
            {runtimeDisplayLabel(runtime)}
          </span>
        </span>
      ) : (
        <span className="text-caption text-faint-foreground">—</span>
      )}
    </ListGridCell>
  );
}

function LastActiveCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const days = row.lastActiveDays;
  return (
    <ListGridCell className="hidden @2xl:flex">
      {days === null ? (
        <span className="truncate text-caption text-muted-foreground">
          {row.agent.archived_at ? "—" : t(($) => $.last_active.none)}
        </span>
      ) : (
        <span className="whitespace-nowrap text-caption tabular-nums text-muted-foreground">
          {days === 0
            ? t(($) => $.last_active.today)
            : t(($) => $.last_active.days_ago, { count: days })}
        </span>
      )}
    </ListGridCell>
  );
}

// ---------------------------------------------------------------------------
// Header row + skeleton
// ---------------------------------------------------------------------------

function AgentListHeader({
  sortField,
  sortDirection,
  onSort,
  allSelected,
  someSelected,
  onToggleAll,
  isColVisible,
}: {
  sortField: AgentSortField;
  sortDirection: ListGridSortDirection;
  onSort: (field: AgentSortField) => void;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
  isColVisible: (key: AgentColumnKey) => boolean;
}) {
  const { t } = useT("agents");
  const sorted = (field: AgentSortField) =>
    sortField === field ? sortDirection : false;
  return (
    <ListGridHeader>
      <div className="flex items-center justify-center">
        <Checkbox
          aria-label={t(($) => $.selection.select_all)}
          checked={allSelected}
          indeterminate={someSelected && !allSelected}
          onCheckedChange={onToggleAll}
          className="opacity-0 transition-opacity group-hover/header:opacity-100 focus-visible:opacity-100 data-checked:opacity-100 data-indeterminate:opacity-100"
        />
      </div>
      <ListGridHeaderCell sorted={sorted("name")} onSort={() => onSort("name")}>
        {t(($) => $.columns.agent)}
      </ListGridHeaderCell>
      <ListGridHeaderCell className="hidden @2xl:flex">{t(($) => $.columns.squads)}</ListGridHeaderCell>
      {isColVisible("status") ? (
        <ListGridHeaderCell>{t(($) => $.columns.status)}</ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="px-0" />
      )}
      {isColVisible("owner") ? (
        <ListGridHeaderCell className="hidden @2xl:flex">
          {t(($) => $.columns.owner)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("access") ? (
        <ListGridHeaderCell className="hidden @2xl:flex">
          {t(($) => $.columns.access)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("runtime") ? (
        <ListGridHeaderCell className="hidden @2xl:flex">
          {t(($) => $.columns.runtime)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("lastActive") ? (
        <ListGridHeaderCell
          className="hidden @2xl:flex"
          sorted={sorted("lastActive")}
          onSort={() => onSort("lastActive")}
        >
          {t(($) => $.columns.last_active)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("runs") ? (
        <ListGridHeaderCell
          className="hidden @2xl:flex"
          align="right"
          sorted={sorted("runs")}
          onSort={() => onSort("runs")}
        >
          {t(($) => $.columns.runs)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("model") ? (
        <ListGridHeaderCell className="hidden @2xl:flex">
          {t(($) => $.columns.model)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("created") ? (
        <ListGridHeaderCell
          className="hidden @2xl:flex"
          sorted={sorted("created")}
          onSort={() => onSort("created")}
        >
          {t(($) => $.columns.created)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      <span aria-hidden="true" />
    </ListGridHeader>
  );
}

function LoadingSkeleton() {
  return (
    <ListGrid
      className={GRID_COLS}
      style={columnTrackVars(
        (key) => !AGENT_DEFAULT_HIDDEN_COLUMNS.includes(key),
      )}
    >
      <ListGridHeader>
        <span aria-hidden="true" />
        <ListGridHeaderCell>
          <Skeleton className="h-3 w-12" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-20" />
        </ListGridHeaderCell>
        <ListGridHeaderCell>
          <Skeleton className="h-3 w-12" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-14" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-14" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-14" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-14" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden @2xl:flex">
          <Skeleton className="h-3 w-10" />
        </ListGridHeaderCell>
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
        <span aria-hidden="true" />
      </ListGridHeader>
      {Array.from({ length: 5 }).map((_, i) => (
        <ListGridRow key={i} className="h-16 hover:bg-transparent">
          <span aria-hidden="true" />
          <ListGridCell className="gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-32 max-w-full" />
              <Skeleton className="h-3 w-48 max-w-full" />
            </div>
          </ListGridCell>
          <ListGridCell className="hidden @2xl:flex">
            <Skeleton className="h-3 w-24" />
          </ListGridCell>
          <ListGridCell>
            <Skeleton className="h-3 w-16" />
          </ListGridCell>
          <ListGridCell className="hidden gap-1.5 @2xl:flex">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className="h-3 w-12" />
          </ListGridCell>
          <ListGridCell className="hidden @2xl:flex">
            <Skeleton className="h-3 w-14" />
          </ListGridCell>
          <ListGridCell className="hidden @2xl:flex">
            <Skeleton className="h-3 w-16" />
          </ListGridCell>
          <ListGridCell className="hidden @2xl:flex">
            <Skeleton className="h-3 w-12" />
          </ListGridCell>
          <ListGridCell className="hidden justify-end @2xl:flex">
            <Skeleton className="h-3 w-8" />
          </ListGridCell>
          <ListGridCell className="hidden px-0 @2xl:flex" />
          <ListGridCell className="hidden px-0 @2xl:flex" />
          <span aria-hidden="true" />
        </ListGridRow>
      ))}
    </ListGrid>
  );
}

// ---------------------------------------------------------------------------
// Batch toolbar — archive (with confirm; archiving cancels active tasks) and
// Page
// ---------------------------------------------------------------------------

export function AgentsPage(_props: AgentsPageProps = {}) {
  const { t } = useT("agents");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const rowLink = useRowLink();
  const currentUser = useAuthStore((s) => s.user);

  const {
    data: agents = [],
    isPending,
    isRefetching,
    isSuccess,
    error: listError,
    refetch: refetchList,
  } = useQuery(agentListOptions(wsId));
  const { data: runtimes = [], isSuccess: runtimesSuccess } = useQuery(
    runtimeListOptions(wsId),
  );
  const { data: members = [] } = useQuery(memberListOptions(wsId));
  const squadQuery = useQuery(squadListOptions(wsId));
  const roleTemplatesQuery = useRoleTemplates();
  const squadTemplatesQuery = useSquadTemplates();
  const roleMetadata = useMemo(() => buildAgentRoleMetadata(
    roleTemplatesQuery.data ?? [], squadTemplatesQuery.data ?? [],
  ), [roleTemplatesQuery.data, squadTemplatesQuery.data]);
  const { data: runCountsRaw = [], isPending: runCountsPending } = useQuery(
    agentRunCounts30dOptions(wsId),
  );
  const { byAgent: presenceMap, loading: presenceLoading } =
    useWorkspacePresenceMap(wsId);
  const { byAgent: activityMap, loading: activityLoading } =
    useWorkspaceActivityMap(wsId);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [search, setSearch] = useState("");

  const rawScope = useAgentsViewStore((s) => s.scope);
  const scope = AGENT_SCOPES.includes(rawScope) ? rawScope : "mine";
  const setScope = useAgentsViewStore((s) => s.setScope);
  const sortField = useAgentsViewStore((s) => s.sortField);
  const sortDirection = useAgentsViewStore((s) => s.sortDirection);
  const hiddenColumns = useAgentsViewStore((s) => s.hiddenColumns);
  const filters = useAgentsViewStore((s) => s.filters);
  const groupBy = useAgentsViewStore((s) => s.groupBy);
  const setGroupBy = useAgentsViewStore((s) => s.setGroupBy);
  const incompleteSelectedSquads = (squadQuery.data ?? []).filter((squad) =>
    !squad.archived_at && squad.agent_member_ids === undefined && filters.squads?.includes(squad.id),
  );
  const membershipQueries = useQueries({ queries: incompleteSelectedSquads.map((squad) => squadMembersOptions(wsId, squad.id)) });
  const resolvedMembers = new Map(incompleteSelectedSquads.flatMap((squad, index) => {
    const data = membershipQueries[index]?.data;
    return data ? [[squad.id, data] as const] : [];
  }));
  const membership = buildAgentSquadMemberships(squadQuery.data ?? [], resolvedMembers);
  const membershipPending = !!filters.squads?.length && (
    squadQuery.isPending || membershipQueries.some((query) => query.isPending)
  );
  const membershipFailed = !!filters.squads?.length && (
    squadQuery.isError || membershipQueries.some((query) => query.isError)
  );
  const metadataPending = roleTemplatesQuery.isPending || squadTemplatesQuery.isPending;
  const metadataFailed = roleTemplatesQuery.isError || squadTemplatesQuery.isError || squadQuery.isError;
  // A failed initial catalog is unknown, not an empty set of built-in roles.
  // Cached data remains usable if only a background refresh failed.
  const roleMetadataUnavailable =
    (roleTemplatesQuery.isError && roleTemplatesQuery.data === undefined) ||
    (squadTemplatesQuery.isError && squadTemplatesQuery.data === undefined);
  const rolesReady = !metadataPending && !roleMetadataUnavailable;
  const resultsUnavailable = membershipFailed;
  const handleSort = useAgentsViewStore((s) => s.toggleSort);
  const handleSortFieldSelect = useAgentsViewStore((s) => s.setSortField);
  const setSortDirection = useAgentsViewStore((s) => s.setSortDirection);
  const toggleColumn = useAgentsViewStore((s) => s.toggleColumn);
  const toggleFilter = useAgentsViewStore((s) => s.toggleFilter);
  const clearFilters = useAgentsViewStore((s) => s.clearFilters);

  const isColVisible = (key: AgentColumnKey) => !hiddenColumns.includes(key);

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runtimesById = useMemo(() => {
    const m = new Map<string, AgentRuntime>();
    for (const r of runtimes) m.set(r.id, r);
    return m;
  }, [runtimes]);

  const runCountsById = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runCountsRaw) m.set(r.agent_id, r.run_count);
    return m;
  }, [runCountsRaw]);

  const membersById = useMemo(() => {
    const m = new Map<string, MemberWithUser>();
    for (const mem of members) m.set(mem.user_id, mem);
    return m;
  }, [members]);

  const isWorkspaceAdmin = useMemo(() => {
    if (!currentUser) return false;
    const me = members.find((m) => m.user_id === currentUser.id);
    return me?.role === "owner" || me?.role === "admin";
  }, [members, currentUser]);

  // Scope counts come from the FULL set (filters never affect them).
  // Archived ignores the ownership lens (see the view store comment).
  const scopeCounts = useMemo<Record<AgentsScope, number>>(() => {
    let mine = 0;
    let all = 0;
    let archived = 0;
    for (const a of agents) {
      if (a.archived_at) {
        archived++;
        continue;
      }
      all++;
      if (currentUser && a.owner_id === currentUser.id) mine++;
    }
    return { mine, all, archived };
  }, [agents, currentUser]);

  // Rows within the current scope, unfiltered, fully assembled — the
  // toolbar's option lists and the "n / total" denominator derive from
  // this; cells never pull their own queries.
  const scopeRows = useMemo<AgentListRow[]>(() => {
    const inScope = agents.filter((a) => {
      if (scope === "archived") return !!a.archived_at;
      if (a.archived_at) return false;
      if (scope === "mine") {
        return !!currentUser && a.owner_id === currentUser.id;
      }
      return true;
    });
    return inScope.map((agent) => {
      const isOwner = !!currentUser?.id && agent.owner_id === currentUser.id;
      const activity = activityMap.get(agent.id) ?? null;
      const role = resolveAgentRole(agent, roleMetadata);
      const category = resolveAgentDirectoryCategory(agent, role, rolesReady);
      const preset = category?.preset;
      return {
        agent,
        role,
        category: category && preset
          ? { ...category, name: t(($) => $.discovery.roles[preset]) }
          : category,
        squads: membership.byAgent.get(agent.id) ?? [],
        runtime: runtimesById.get(agent.runtime_id) ?? null,
        presence: presenceMap.get(agent.id) ?? null,
        activity,
        runCount: runCountsById.get(agent.id) ?? 0,
        lastActiveDays: lastActiveDaysAgo(activity),
        owner: agent.owner_id ? membersById.get(agent.owner_id) ?? null : null,
        isOwnedByMe: isOwner,
        canManage: isWorkspaceAdmin || isOwner,
      };
    });
  }, [
    agents,
    scope,
    currentUser,
    runtimesById,
    membersById,
    presenceMap,
    activityMap,
    runCountsById,
    isWorkspaceAdmin,
    roleMetadata,
    rolesReady,
    t,
    membership.byAgent,
  ]);

  const categoriesIncomplete = scopeRows.some((row) => row.category === null);
  const categoryResultsIncomplete = categoriesIncomplete && filters.categories.some((key) => key.startsWith("preset:"));
  const searchMetadataIncomplete = !!search.trim() && (
    (!rolesReady && scopeRows.some((row) => !!row.agent.template_key)) || squadQuery.isPending ||
    (squadQuery.isError && squadQuery.data === undefined)
  );

  // Visible rows: local search + filters, then sort.
  const rows = useMemo<AgentListRow[]>(() => {
    const filtered = scopeRows.filter((row) => rowMatchesFilters(row, filters, search));

    const dir = sortDirection === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      if (sortField === "name") {
        return a.agent.name.localeCompare(b.agent.name) * dir;
      }
      if (sortField === "runs") {
        return (a.runCount - b.runCount) * dir ||
          a.agent.name.localeCompare(b.agent.name);
      }
      if (sortField === "created") {
        return (
          (Date.parse(a.agent.created_at) - Date.parse(b.agent.created_at)) *
          dir
        );
      }
      // lastActive: smaller daysAgo = more recent. "desc" (the default)
      // means most recently active first; never-active rows sort last in
      // both directions. Run count breaks ties.
      const av = a.lastActiveDays ?? Number.POSITIVE_INFINITY;
      const bv = b.lastActiveDays ?? Number.POSITIVE_INFINITY;
      const byDays = sortDirection === "desc" ? av - bv : bv - av;
      return (
        byDays || b.runCount - a.runCount ||
        a.agent.name.localeCompare(b.agent.name)
      );
    });
    return filtered;
  }, [scopeRows, search, filters, sortField, sortDirection]);

  const noMatchText = useMemo(() => {
    const query = search.trim();
    if (query) {
      if (scope === "archived") {
        return t(($) => $.no_matches.search_archived, { query });
      }
      if (countActiveFilterDimensions(filters) > 0) {
        return t(($) => $.no_matches.search_active_filtered, { query });
      }
      return t(($) => $.no_matches.search_active, { query });
    }
    if (scope === "archived") return t(($) => $.no_matches.no_archived);
    if (countActiveFilterDimensions(filters) > 0) {
      return t(($) => $.no_matches.no_filter_match);
    }
    return t(($) => $.no_matches.title);
  }, [filters, scope, search, t]);

  // Row virtualization — headless math, offsets as padding on the rows
  // wrapper, fixed-height rows. The scroll element is the SINGLE outer
  // scroller (both axes): splitting horizontal scrolling (wrapper) from
  // vertical scrolling (an inner element) connected by an h-full
  // percentage bridge caused a non-converging layout loop (flickering
  // double scrollbars) and clipped the last row under the horizontal
  // scrollbar. The sticky header pins inside this scroller; the vertical
  // scrollbar spans the full pane height (Linear's structure).
  type DirectoryItem = { kind: "agent"; row: AgentListRow } | { kind: "group"; key: string; label: string; count: number };
  const directoryItems: DirectoryItem[] = [];
  if (groupBy === "category") {
    const groups = new Map<string, { label: string; rows: AgentListRow[] }>();
    for (const row of rows) {
      const key = row.category?.key ?? "unavailable";
      const group = groups.get(key) ?? {
        label: row.category?.name ?? t(($) => metadataPending ? $.category.pending : $.category.unavailable),
        rows: [],
      };
      group.rows.push(row);
      groups.set(key, group);
    }
    const keys = [
      ...AGENT_CATEGORY_PRESET_ORDER.map((preset) => `preset:${preset}`),
      ...[...groups.keys()].filter((key) => key.startsWith("custom:")).sort((a, b) => groups.get(a)!.label.localeCompare(groups.get(b)!.label)),
      "unavailable",
    ];
    for (const key of keys) {
      const group = groups.get(key);
      if (!group) continue;
      directoryItems.push({ kind: "group", key, label: group.label, count: group.rows.length });
      directoryItems.push(...group.rows.map((row): DirectoryItem => ({ kind: "agent", row })));
    }
  } else {
    directoryItems.push(...rows.map((row): DirectoryItem => ({ kind: "agent", row })));
  }
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: directoryItems.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: (index) => directoryItems[index]?.kind === "group" ? 36 : ROW_HEIGHT,
    getItemKey: (index) => {
      const item = directoryItems[index];
      return item?.kind === "group" ? `group-${item.key}` : item?.row.agent.id ?? index;
    },
    overscan: 10,
  });

  // Straight to the manual form: a duplicate already has every field decided,
  // so the method chooser would be a step with nothing to choose.
  const duplicateHref = useCallback(
    (agent: Agent) =>
      `${paths.newAgentManual()}?duplicate=${encodeURIComponent(agent.id)}`,
    [paths],
  );

  const selectableRows = resultsUnavailable ? [] : rows;
  const selectedRows = selectableRows.filter((row) => selectedIds.has(row.agent.id));
  const allSelected = selectableRows.length > 0 && selectedRows.length === selectableRows.length;
  const someSelected = selectedRows.length > 0 && !allSelected;
  const handleToggleAll = () => {
    setSelectedIds(
      allSelected ? new Set() : new Set(selectableRows.map((r) => r.agent.id)),
    );
  };

  const virtualItems = rowVirtualizer.getVirtualItems();
  const firstVirtual = virtualItems[0];
  const lastVirtual = virtualItems[virtualItems.length - 1];
  const virtualPadding = {
    top: firstVirtual ? firstVirtual.start : 0,
    bottom: lastVirtual
      ? rowVirtualizer.getTotalSize() - lastVirtual.end
      : 0,
  };

  if (listError) {
    return (
      <ListError
        onCreate={() => navigation.push(paths.newAgent())}
        listError={listError}
        onRetry={() => refetchList()}
      />
    );
  }

  const totalCount = agents.filter((a) => !a.archived_at).length;
  const showEmpty = isSuccess && agents.length === 0;

  // The active sort field / availability filter reads columns that arrive in
  // separate queries from the main agent list (activity → lastActiveDays,
  // run-counts → runCount, presence → availability). Rendering real rows
  // before those land would sort on placeholder values (lastActiveDays
  // null→Infinity, runCount 0) and visibly re-order the list once each query
  // resolves. Gate the first real paint on exactly the auxiliary queries the
  // current sort / filter depends on — nothing for name/created, run-counts
  // for runs, activity + run-counts (its tiebreaker) for the default
  // lastActive, plus presence whenever an availability filter is active. The
  // queries still run in parallel, so this defers the first paint by at most
  // one extra round-trip (shown as skeleton) and never serialises them. An
  // empty workspace (showEmpty) skips the gate so the empty state is never
  // blocked on the auxiliary queries.
  const needsRunCounts = sortField === "lastActive" || sortField === "runs";
  const needsActivity = sortField === "lastActive";
  const needsPresence = filters.availability.length > 0;
  const listReady =
    (!needsActivity || !activityLoading) &&
    (!needsRunCounts || !runCountsPending) &&
    (!needsPresence || !presenceLoading) &&
    !membershipPending;

  return (
    // relative: positioning anchor for the batch toolbar (page-centered,
    // not viewport-centered).
    <div className="relative flex flex-1 min-h-0 flex-col max-md:overflow-y-auto">
      <PageHeaderBar
        totalCount={totalCount}
        refreshing={isRefetching && (showEmpty || listReady)}
        onCreate={() => navigation.push(paths.newAgent())}
        showCreate={!showEmpty}
      />

      {isPending || (!showEmpty && !listReady) ? (
        <PageLoading>
          <div className="flex-1 overflow-y-auto @container">
            <LoadingSkeleton />
          </div>
        </PageLoading>
      ) : showEmpty ? (
        <AgentWelcome key={wsId} runtimeConnected={runtimesSuccess && runtimes.some((runtime) => runtime.status === "online")} />
      ) : (
        <>
          <AgentListToolbar
            scope={scope}
            onScopeChange={setScope}
            scopeCounts={scopeCounts}
            search={search}
            onSearchChange={setSearch}
            filters={filters}
            onToggleFilter={toggleFilter}
            onClearFilters={clearFilters}
            sortField={sortField}
            sortDirection={sortDirection}
            onSortFieldChange={handleSortFieldSelect}
            onSortDirectionChange={setSortDirection}
            hiddenColumns={hiddenColumns}
            groupBy={groupBy}
            onGroupByChange={setGroupBy}
            onToggleColumn={toggleColumn}
            allRows={scopeRows}
            members={members}
            squads={squadQuery.data ?? []}
            visibleCount={resultsUnavailable ? 0 : rows.length}
          />
          <AgentDiscoveryToolbar rows={scopeRows} squads={squadQuery.data ?? []} filters={filters} onToggleFilter={toggleFilter} />
          {metadataPending && categoryResultsIncomplete && (
            <p role="status" className="px-5 py-2 text-caption text-muted-foreground">{t(($) => $.category.results_pending)}</p>
          )}
          {(metadataFailed || membershipFailed) && (
            <div role="alert" className="flex items-center gap-3 px-5 py-2 text-caption text-muted-foreground">
              {t(($) => membershipFailed ? $.discovery.membership_failed : $.discovery.metadata_failed)}
              <Button size="sm" variant="ghost" onClick={() => {
                void squadQuery.refetch(); void roleTemplatesQuery.refetch(); void squadTemplatesQuery.refetch();
                membershipQueries.forEach((query) => { void query.refetch(); });
              }}>{t(($) => $.discovery.retry)}</Button>
            </div>
          )}
          <div
            ref={listScrollRef}
            // Keep the header, a group heading and one row scrollable when the
            // compact footer wraps. The page can scroll in shorter windows.
            className={`min-h-0 flex-1 overflow-auto @container${selectedRows.length > 0 ? " max-md:min-h-[calc(var(--agent-row-height)+4.5rem)]" : ""}`}
            style={{ "--agent-row-height": `${ROW_HEIGHT}px` } as React.CSSProperties}
          >
            <ListGrid
              className={`${GRID_COLS} @2xl:min-w-[var(--agc-minw)]`}
              style={columnTrackVars(isColVisible)}
            >
              <AgentListHeader
                sortField={sortField}
                sortDirection={sortDirection}
                onSort={handleSort}
                allSelected={allSelected}
                someSelected={someSelected}
                onToggleAll={handleToggleAll}
                isColVisible={isColVisible}
              />
              <ListGridBody
                style={{
                  paddingTop: virtualPadding.top,
                  paddingBottom:
                    virtualPadding.bottom + LIST_GRID_BOTTOM_CLEARANCE,
                }}
              >
                {!resultsUnavailable && !categoryResultsIncomplete && !searchMetadataIncomplete && rows.length === 0 && (
                  <div className="col-span-full py-16 text-center text-body text-muted-foreground">
                    {noMatchText}
                  </div>
                )}
                {!resultsUnavailable && virtualItems.map((vi) => {
                  const item = directoryItems[vi.index];
                  if (!item) return null;
                  if (item.kind === "group") return (
                    <div key={`group-${item.key}`} className="col-span-full flex h-9 items-center gap-2 bg-muted/40 px-5 text-caption font-semibold">
                      <span className="truncate" title={item.label}>{item.label}</span>
                      <span className="font-normal tabular-nums text-muted-foreground">{item.count}</span>
                    </div>
                  );
                  const row = item.row;
                  return (
                    <ListGridRow
                      key={row.agent.id}
                      className={`h-16 cursor-pointer ${
                        selectedIds.has(row.agent.id) ? "bg-accent/30" : ""
                      }`}
                      {...rowLink(paths.agentDetail(row.agent.id), row.agent.name)}
                    >
                      <CheckboxCell
                        checked={selectedIds.has(row.agent.id)}
                        label={t(($) => $.selection.select_agent, { name: row.agent.name })}
                        onToggle={() => toggleSelected(row.agent.id)}
                      />
                      <NameCell row={row} showOwner={scope !== "mine" && !isColVisible("owner")} showStatusDot={!isColVisible("status")} />
                      <SquadsCell row={row} />
                      {isColVisible("status") ? (
                        <StatusCell row={row} />
                      ) : (
                        <ListGridCell className="px-0" />
                      )}
                      {isColVisible("owner") ? (
                        <OwnerCell row={row} />
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("access") ? (
                        <AccessCell row={row} />
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("runtime") ? (
                        <RuntimeCell row={row} />
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("lastActive") ? (
                        <LastActiveCell row={row} />
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("runs") ? (
                        <ListGridCell className="hidden justify-end font-mono text-caption tabular-nums text-muted-foreground @2xl:flex">
                          {row.runCount.toLocaleString()}
                        </ListGridCell>
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("model") ? (
                        <ListGridCell className="hidden @2xl:flex">
                          <span className="min-w-0 truncate text-caption text-muted-foreground">
                            {row.agent.model || "—"}
                          </span>
                        </ListGridCell>
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      {isColVisible("created") ? (
                        <ListGridCell className="hidden whitespace-nowrap text-caption tabular-nums text-muted-foreground @2xl:flex">
                          {new Date(
                            row.agent.created_at,
                          ).toLocaleDateString()}
                        </ListGridCell>
                      ) : (
                        <ListGridCell className="hidden px-0 @2xl:flex" />
                      )}
                      <ListGridCell className="justify-end px-0">
                        <span
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center"
                        >
                          <AgentRowActions
                            agent={row.agent}
                            presence={row.presence}
                            canManage={row.canManage}
                            duplicateHref={duplicateHref(row.agent)}
                          />
                        </span>
                      </ListGridCell>
                    </ListGridRow>
                  );
                })}
              </ListGridBody>
            </ListGrid>
          </div>
        </>
      )}

      <AgentBatchToolbar
        rows={selectedRows}
        members={members}
        currentUserId={currentUser?.id ?? null}
        onClear={() => setSelectedIds(new Set())}
      />

    </div>
  );
}
