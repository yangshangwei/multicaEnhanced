"use client";

import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  CircleDot,
  Cpu,
  Filter,
  Globe,
  Lock,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  User,
  Users,
  X,
} from "lucide-react";
import {
  ALL_ACCESS_SCOPES,
  effectiveAccessScope,
  type AgentAvailability,
} from "@multica/core/agents";
import type { MemberWithUser, Squad } from "@multica/core/types";
import { runtimeDisplayLabel } from "@multica/core/runtimes";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import {
  AGENT_SCOPES,
  type AgentColumnKey,
  type AgentGroupBy,
  type AgentListFilters,
  type AgentsScope,
  type AgentSortDirection,
  type AgentSortField,
} from "@multica/core/agents/stores";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { Switch } from "@multica/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { SquadAvatar } from "../../common/squad-avatar";
import { ProviderLogo } from "../../runtimes/components/provider-logo";
import { FILTER_ITEM_CLASS, HoverCheck } from "../../common/hover-check";
import { availabilityConfig } from "../presence";
import { useT } from "../../i18n";
import type { AgentListRow } from "./agents-page";
import { PAGE_GUTTER } from "../../layout/page-header";
import { cn } from "@multica/ui/lib/utils";

const COLUMN_KEYS: AgentColumnKey[] = [
  "status",
  "owner",
  "access",
  "runtime",
  "lastActive",
  "runs",
  "model",
  "created",
];

const SORT_FIELDS: AgentSortField[] = [
  "lastActive",
  "name",
  "runs",
  "created",
];

const AVAILABILITY_VALUES: AgentAvailability[] = [
  "online",
  "unstable",
  "offline",
];

export function countActiveFilterDimensions(
  filters: AgentListFilters,
): number {
  let count = 0;
  if (filters.availability.length > 0) count++;
  if (filters.runtimes.length > 0) count++;
  if (filters.owners.length > 0) count++;
  if (filters.models.length > 0) count++;
  if (filters.access.length > 0) count++;
  if (filters.categories?.length) count++;
  if (filters.squads?.length) count++;
  return count;
}

const ACCESS_SCOPES = ALL_ACCESS_SCOPES;

export function AgentListToolbar({
  scope,
  onScopeChange,
  scopeCounts,
  search,
  onSearchChange,
  filters,
  onToggleFilter,
  onClearFilters,
  sortField,
  sortDirection,
  onSortFieldChange,
  onSortDirectionChange,
  hiddenColumns,
  groupBy,
  onGroupByChange,
  onToggleColumn,
  allRows,
  members,
  squads = [],
  visibleCount,
}: {
  scope: AgentsScope;
  onScopeChange: (scope: AgentsScope) => void;
  /** Per-scope totals from the FULL set — scope counts ignore filters. */
  scopeCounts: Record<AgentsScope, number>;
  search: string;
  onSearchChange: (value: string) => void;
  filters: AgentListFilters;
  onToggleFilter: (key: keyof AgentListFilters, value: string) => void;
  onClearFilters: () => void;
  sortField: AgentSortField;
  sortDirection: AgentSortDirection;
  onSortFieldChange: (field: AgentSortField) => void;
  onSortDirectionChange: (direction: AgentSortDirection) => void;
  hiddenColumns: AgentColumnKey[];
  groupBy: AgentGroupBy;
  onGroupByChange: (groupBy: AgentGroupBy) => void;
  onToggleColumn: (key: AgentColumnKey) => void;
  /** Rows within the current scope, unfiltered — filter option lists and
   *  counts derive from this set. */
  allRows: AgentListRow[];
  members: MemberWithUser[];
  squads?: Squad[];
  /** Rows surviving the filters — shown as "n / total" when narrowed. */
  visibleCount: number;
}) {
  const { t } = useT("agents");

  const activeCount = countActiveFilterDimensions(filters);
  const moreFilterCount = activeCount - Number(Boolean(filters.categories?.length)) - Number(Boolean(filters.squads?.length));
  const hasMoreFilters = moreFilterCount > 0;
  const hasActiveFilters = activeCount > 0;
  const hasSearch = search.trim().length > 0;
  const selectedSquads = filters.squads ?? [];
  const activeSquads = squads.filter((squad) => !squad.archived_at);
  const selectedSquad = selectedSquads.length === 1
    ? activeSquads.find((squad) => squad.id === selectedSquads[0]) ?? null
    : null;
  const squadCounts = new Map<string, number>();
  for (const row of allRows) {
    for (const s of row.squads ?? []) {
      squadCounts.set(s.squadId, (squadCounts.get(s.squadId) ?? 0) + 1);
    }
  }

  // Option lists with counts, derived from the scope's unfiltered rows so
  // toggling one dimension doesn't make the others' options vanish.
  const availabilityCounts = new Map<string, number>();
  const runtimeOptions = new Map<string, { name: string; provider: string; count: number }>();
  const accessCounts = new Map<string, number>();
  for (const row of allRows) {
    if (row.presence) {
      availabilityCounts.set(
        row.presence.availability,
        (availabilityCounts.get(row.presence.availability) ?? 0) + 1,
      );
    }
    const rt = row.runtime;
    if (rt) {
      const entry = runtimeOptions.get(rt.id);
      if (entry) entry.count += 1;
      else runtimeOptions.set(rt.id, { name: runtimeDisplayLabel(rt), provider: rt.provider, count: 1 });
    }
    const a = effectiveAccessScope(row.agent.permission_mode, row.agent.invocation_targets);
    accessCounts.set(a, (accessCounts.get(a) ?? 0) + 1);
  }

  // Owner options: members who own at least one agent in the current scope.
  const memberById = new Map(members.map((m) => [m.user_id, m]));
  const ownerCounts = new Map<string, number>();
  const modelCounts = new Map<string, number>();
  for (const row of allRows) {
    const oid = row.agent.owner_id;
    if (oid) ownerCounts.set(oid, (ownerCounts.get(oid) ?? 0) + 1);
    const model = row.agent.model;
    if (model) modelCounts.set(model, (modelCounts.get(model) ?? 0) + 1);
  }

  const SCOPE_LABELS: Record<AgentsScope, string> = {
    mine: t(($) => $.scope.mine),
    all: t(($) => $.scope.all),
    archived: t(($) => $.scope.archived),
  };

  const SORT_LABELS: Record<AgentSortField, string> = {
    lastActive: t(($) => $.columns.last_active),
    name: t(($) => $.columns.agent),
    runs: t(($) => $.columns.runs),
    created: t(($) => $.columns.created),
  };

  const COLUMN_LABELS: Record<AgentColumnKey, string> = {
    status: t(($) => $.columns.status),
    owner: t(($) => $.columns.owner),
    access: t(($) => $.columns.access),
    runtime: t(($) => $.columns.runtime),
    lastActive: t(($) => $.columns.last_active),
    runs: t(($) => $.columns.runs),
    model: t(($) => $.columns.model),
    created: t(($) => $.columns.created),
  };
  const sortLabel = SORT_LABELS[sortField];

  const countBadge = (n: number) => (
    <span className="ml-auto pl-3 text-caption text-muted-foreground">{n}</span>
  );

  return (
    <div className={cn("h-12 shrink-0 overflow-x-auto [-webkit-overflow-scrolling:touch]", PAGE_GUTTER)}>
      <div className="flex h-full w-max min-w-full items-center justify-between gap-2">
        {/* Left: local search + scope buttons + result count. Scope mixes the
          ownership lens (mine/all) with the archived lifecycle stage. Button
          styling and the <md dropdown collapse follow the issues header's
          scope buttons. */}
      <div className="flex min-w-0 items-center gap-2">
        <div className="relative min-w-0 shrink-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label={t(($) => $.page.search_placeholder)}
            placeholder={t(($) => $.page.search_placeholder)}
            className="h-8 w-40 pl-8 text-body md:w-56"
          />
        </div>

        <div className="hidden shrink-0 items-center rounded-lg bg-muted/70 p-0.5 ring-1 ring-inset ring-border dark:bg-surface md:flex">
          {AGENT_SCOPES.map((s) => (
            <Button
              key={s}
              variant="ghost"
              size="sm"
              aria-pressed={scope === s}
              className={cn(
                "h-7 gap-1.5 rounded-md px-2.5",
                scope === s
                  ? "bg-surface font-medium text-foreground shadow-surface hover:bg-surface hover:text-foreground dark:bg-surface-selected dark:hover:bg-surface-selected"
                  : "text-muted-foreground hover:bg-transparent hover:text-foreground",
              )}
              onClick={() => onScopeChange(s)}
            >
              {SCOPE_LABELS[s]}
              <span className="tabular-nums text-caption text-muted-foreground">
                {scopeCounts[s]}
              </span>
            </Button>
          ))}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 gap-1 text-muted-foreground md:hidden"
              >
                <span className="truncate">{SCOPE_LABELS[scope]}</span>
                <ChevronDown className="size-3 text-muted-foreground" />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-auto">
            <DropdownMenuRadioGroup
              value={scope}
              onValueChange={(value) => onScopeChange(value as AgentsScope)}
            >
              {AGENT_SCOPES.map((s) => (
                <DropdownMenuRadioItem key={s} value={s}>
                  {SCOPE_LABELS[s]}
                  <span className="ml-2 tabular-nums text-caption text-muted-foreground">
                    {scopeCounts[s]}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        {(hasActiveFilters || hasSearch) && (
          <span
            title={t(($) => $.toolbar.result_count_title)}
            className="hidden shrink-0 text-caption tabular-nums text-muted-foreground md:inline"
          >
            {visibleCount} / {allRows.length}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {/* Squad filter — sits alongside More filters so all list filters live in one quiet row. */}
        {(activeSquads.length > 0 || selectedSquads.length > 0) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant={selectedSquads.length > 0 ? "brandSubtle" : "ghost"}
                  aria-label={t(($) => $.discovery.squads)}
                  className={cn(
                    "h-8 max-w-full gap-1.5 px-2.5",
                    selectedSquads.length === 0 && "text-muted-foreground",
                  )}
                >
                  {selectedSquad ? (
                    <span aria-hidden="true" className="shrink-0">
                      <SquadAvatar
                        name={selectedSquad.name}
                        initials={selectedSquad.name.slice(0, 2).toUpperCase()}
                        avatarUrl={selectedSquad.avatar_url ? resolvePublicFileUrl(selectedSquad.avatar_url) : null}
                        templateKey={selectedSquad.template_key}
                        size="xs"
                      />
                    </span>
                  ) : (
                    <Users className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="hidden max-w-44 truncate md:inline">
                    {selectedSquad?.name ?? t(($) => $.discovery.squads)}
                  </span>
                  {selectedSquads.length > 1 && (
                    <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-brand px-1 text-micro font-semibold tabular-nums text-brand-foreground">
                      {selectedSquads.length}
                    </span>
                  )}
                  <ChevronDown className="hidden size-3 shrink-0 text-faint-foreground md:inline" aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-64 p-1.5">
              <DropdownMenuItem
                className="gap-2 rounded-md px-2 py-1.5"
                onClick={() => selectedSquads.forEach((id) => onToggleFilter("squads", id))}
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                >
                  <Users className="size-3" />
                </span>
                <span className={cn("min-w-0 flex-1 truncate text-body", selectedSquads.length === 0 && "font-medium text-foreground")}>
                  {t(($) => $.discovery.all_squads)}
                </span>
                {selectedSquads.length === 0 && (
                  <Check aria-hidden="true" className="size-3.5 shrink-0 text-brand" />
                )}
              </DropdownMenuItem>
              {activeSquads.length > 0 && <DropdownMenuSeparator className="my-1" />}
              <div className="max-h-64 overflow-y-auto">
                {activeSquads.map((squad) => {
                  const checked = selectedSquads.includes(squad.id);
                  const count = squadCounts.get(squad.id) ?? 0;
                  return (
                    <DropdownMenuCheckboxItem
                      key={squad.id}
                      checked={checked}
                      onCheckedChange={() => onToggleFilter("squads", squad.id)}
                      className={cn(FILTER_ITEM_CLASS, "gap-2 rounded-md px-2 py-1.5")}
                    >
                      <HoverCheck checked={checked} />
                      <span aria-hidden="true" className="shrink-0">
                        <SquadAvatar
                          name={squad.name}
                          initials={squad.name.slice(0, 2).toUpperCase()}
                          avatarUrl={squad.avatar_url ? resolvePublicFileUrl(squad.avatar_url) : null}
                          templateKey={squad.template_key}
                          size="sm"
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{squad.name}</span>
                      {count > 0 && (
                        <span aria-hidden="true" className="ml-auto pl-2 text-caption tabular-nums text-muted-foreground">
                          {count}
                        </span>
                      )}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* Filter */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant={hasMoreFilters ? "brandSubtle" : "ghost"}
                aria-label={t(($) => $.toolbar.more_filters)}
                size="sm"
                className={cn("h-8 gap-1.5 px-2.5", !hasMoreFilters && "text-muted-foreground")}
              >
                <Filter className="size-3.5" aria-hidden="true" />
                <span className="hidden md:inline">{t(($) => $.toolbar.more_filters)}</span>
                {hasMoreFilters && (
                  <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-brand px-1 text-micro font-semibold tabular-nums text-brand-foreground">
                    {moreFilterCount}
                  </span>
                )}
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            {/* Availability */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="gap-2">
                <CircleDot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">
                  {t(($) => $.toolbar.section_availability)}
                </span>
                {filters.availability.length > 0 && (
                  <span className="text-caption font-medium text-primary">
                    {filters.availability.length}
                  </span>
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-auto min-w-44">
                {AVAILABILITY_VALUES.map((value) => {
                  const visual = availabilityConfig[value];
                  return (
                    <DropdownMenuCheckboxItem
                      key={value}
                      checked={filters.availability.includes(value)}
                      onCheckedChange={() =>
                        onToggleFilter("availability", value)
                      }
                      className={FILTER_ITEM_CLASS}
                    >
                      <HoverCheck
                        checked={filters.availability.includes(value)}
                      />
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${visual.dotClass}`}
                      />
                      {t(($) => $.availability[value])}
                      {countBadge(availabilityCounts.get(value) ?? 0)}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Access — effective access scope (workspace / specific-people / owner-only).
                Mirrors Availability's keyboard/ARIA pattern. */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="gap-2">
                <Shield className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">
                  {t(($) => $.toolbar.section_access)}
                </span>
                {filters.access.length > 0 && (
                  <span className="text-caption font-medium text-primary">
                    {filters.access.length}
                  </span>
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-auto min-w-48">
                {ACCESS_SCOPES.map((value) => {
                  const AccessIcon = value === "workspace"
                    ? Globe
                    : value === "specific-people"
                      ? Users
                      : Lock;
                  return (
                    <DropdownMenuCheckboxItem
                      key={value}
                      checked={filters.access.includes(value)}
                      onCheckedChange={() => onToggleFilter("access", value)}
                      className={cn(FILTER_ITEM_CLASS, "gap-2")}
                    >
                      <HoverCheck checked={filters.access.includes(value)} />
                      <AccessIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 truncate">
                        {t(($) =>
                          value === "workspace"
                            ? $.access.scope_labels.workspace
                            : value === "specific-people"
                              ? $.access.scope_labels.specific_people
                              : $.access.scope_labels.owner_only,
                        )}
                      </span>
                      {countBadge(accessCounts.get(value) ?? 0)}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Runtime */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="gap-2">
                <Server className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">
                  {t(($) => $.toolbar.section_runtime)}
                </span>
                {filters.runtimes.length > 0 && (
                  <span className="text-caption font-medium text-primary">
                    {filters.runtimes.length}
                  </span>
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 w-auto min-w-52 overflow-y-auto">
                {[...runtimeOptions.entries()].map(([id, { name, provider, count }]) => (
                  <DropdownMenuCheckboxItem
                    key={id}
                    checked={filters.runtimes.includes(id)}
                    onCheckedChange={() => onToggleFilter("runtimes", id)}
                    className={cn(FILTER_ITEM_CLASS, "gap-2")}
                  >
                    <HoverCheck checked={filters.runtimes.includes(id)} />
                    <ProviderLogo provider={provider} className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{name}</span>
                    {countBadge(count)}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Owner composes with the selected scope, like other filters. */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="gap-2">
                <User className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1">
                  {t(($) => $.toolbar.section_owner)}
                </span>
                {filters.owners.length > 0 && (
                  <span className="text-caption font-medium text-primary">
                    {filters.owners.length}
                  </span>
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-72 w-auto min-w-48 overflow-y-auto">
                {[...ownerCounts.entries()].map(([userId, count]) => {
                  const m = memberById.get(userId);
                  return (
                    <DropdownMenuCheckboxItem
                      key={userId}
                      checked={filters.owners.includes(userId)}
                      onCheckedChange={() => onToggleFilter("owners", userId)}
                      className={FILTER_ITEM_CLASS}
                    >
                      <HoverCheck checked={filters.owners.includes(userId)} />
                      <ActorAvatar
                        name={m?.name ?? userId.slice(0, 8)}
                        initials={(m?.name ?? "?").slice(0, 2).toUpperCase()}
                        avatarUrl={resolvePublicFileUrl(m?.avatar_url ?? null)}
                        size="sm"
                      />
                      <span className="min-w-0 truncate">
                        {m?.name ?? userId.slice(0, 8)}
                      </span>
                      {countBadge(count)}
                    </DropdownMenuCheckboxItem>
                  );
                })}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* Model — runtime-native model id (categorical column → filter) */}
            {modelCounts.size > 0 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger className="gap-2">
                  <Cpu className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">
                    {t(($) => $.toolbar.section_model)}
                  </span>
                  {filters.models.length > 0 && (
                    <span className="text-caption font-medium text-primary">
                      {filters.models.length}
                    </span>
                  )}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-72 w-auto min-w-44 overflow-y-auto">
                  {[...modelCounts.entries()].map(([model, count]) => (
                    <DropdownMenuCheckboxItem
                      key={model}
                      checked={filters.models.includes(model)}
                      onCheckedChange={() => onToggleFilter("models", model)}
                      className={FILTER_ITEM_CLASS}
                    >
                      <HoverCheck checked={filters.models.includes(model)} />
                      <span className="min-w-0 truncate">{model}</span>
                      {countBadge(count)}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {hasActiveFilters && (
          <Button variant="ghost" size="sm" onClick={onClearFilters}
            aria-label={t(($) => $.toolbar.clear_filters_count, { count: activeCount })}
            title={t(($) => $.toolbar.clear_filters_count, { count: activeCount })}
            className="gap-1.5 text-muted-foreground">
            <X className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{t(($) => $.toolbar.clear_filters)}</span>
            <span className="tabular-nums">{activeCount}</span>
          </Button>
        )}

        <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-surface-border" />

        {/* Display settings */}
        <Popover>
          <Tooltip>
            <PopoverTrigger
              render={
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 gap-1.5 px-0 text-muted-foreground md:w-auto md:px-2.5"
                      aria-label={t(($) => $.toolbar.display_label)}
                    >
                      <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                      <span className="hidden md:inline">{t(($) => $.toolbar.display_label)}</span>
                    </Button>
                  }
                />
              }
            />
            <TooltipContent side="bottom">
              {t(($) => $.toolbar.display)}
            </TooltipContent>
          </Tooltip>
          <PopoverContent align="end" className="w-64 p-0">
            <div className="space-y-2 border-b px-3 py-3">
              <span className="text-caption font-medium text-muted-foreground">{t(($) => $.discovery.group_by)}</span>
              <div className="flex gap-1" role="group" aria-label={t(($) => $.discovery.group_by)}>
                {(["category", "none"] as const).map((option) => (
                  <Button key={option} size="sm" variant="ghost" aria-pressed={groupBy === option}
                    className={groupBy === option ? "flex-1 bg-accent font-semibold text-accent-foreground" : "flex-1 text-muted-foreground"}
                    onClick={() => onGroupByChange(option)}>
                    {t(($) => $.discovery.grouping[option])}
                  </Button>
                ))}
              </div>
            </div>
            <div className="border-b px-3 py-2.5">
              <span className="text-caption font-medium text-muted-foreground">
                {t(($) => $.toolbar.sort_by)}
              </span>
              <div className="mt-2 flex items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 justify-between text-caption"
                      >
                        {sortLabel}
                        <ChevronDown className="size-3 text-muted-foreground" />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="start" className="w-auto">
                    <DropdownMenuRadioGroup
                      value={sortField}
                      onValueChange={(v) =>
                        onSortFieldChange(v as AgentSortField)
                      }
                    >
                      {SORT_FIELDS.map((field) => (
                        <DropdownMenuRadioItem key={field} value={field}>
                          {SORT_LABELS[field]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() =>
                    onSortDirectionChange(
                      sortDirection === "asc" ? "desc" : "asc",
                    )
                  }
                  title={
                    sortDirection === "asc"
                      ? t(($) => $.toolbar.direction_asc)
                      : t(($) => $.toolbar.direction_desc)
                  }
                >
                  {sortDirection === "asc" ? (
                    <ArrowUp className="size-3.5" />
                  ) : (
                    <ArrowDown className="size-3.5" />
                  )}
                </Button>
              </div>
            </div>

            <div className="px-3 py-2.5">
              <span className="text-caption font-medium text-muted-foreground">
                {t(($) => $.toolbar.section_columns)}
              </span>
              <div className="mt-2 space-y-2">
                {COLUMN_KEYS.map((key) => (
                  <label
                    key={key}
                    className="flex cursor-pointer items-center justify-between"
                  >
                    <span className="text-body">{COLUMN_LABELS[key]}</span>
                    <Switch
                      size="sm"
                      checked={!hiddenColumns.includes(key)}
                      onCheckedChange={() => onToggleColumn(key)}
                    />
                  </label>
                ))}
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      </div>
    </div>
  );
}
