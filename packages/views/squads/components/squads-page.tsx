"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ExternalLink,
  Filter,
  Loader2,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { DOCS_SLUGS } from "@multica/core/docs";
import {
  agentListOptions,
  memberListOptions,
  squadListOptions,
  workspaceKeys,
} from "@multica/core/workspace/queries";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { useAuthStore } from "@multica/core/auth";
import { api } from "@multica/core/api";
import {
  useSquadsViewStore,
  SQUAD_SCOPES,
  SQUAD_DEFAULT_HIDDEN_COLUMNS,
  type SquadColumnKey,
  type SquadListFilters,
  type SquadsScope,
  type SquadSortField,
} from "@multica/core/squads/stores";
import type { Agent, MemberWithUser, Squad } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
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
  ListGrid,
  ListGridCell,
  ListGridHeader,
  ListGridHeaderCell,
  ListGridRow,
  LIST_GRID_BOTTOM_CLEARANCE,
  type ListGridSortDirection,
} from "@multica/ui/components/ui/list-grid";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Switch } from "@multica/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { SquadAvatar } from "../../common/squad-avatar";
import { ActorAvatar } from "../../common/actor-avatar";
import { FILTER_ITEM_CLASS, HoverCheck } from "../../common/hover-check";
import {
  AppLink,
  currentPath,
  rowLinkInteractiveProps,
  useNavigation,
  useIntentNavigate,
  useRowLink,
} from "../../navigation";
import {
  CollectionPageHeader,
  CollectionPageState,
} from "../../layout/collection-page";
import { PageLoading } from "../../common/page-loading";
import { useT } from "../../i18n";
import { PAGE_TOOLBAR } from "../../layout/page-header";
import { SquadWelcome } from "./squad-welcome";

// Reveal secondary columns as the container grows. Including 44px touch
// actions, the tiers need 664px / 820px / 936px and fit @2xl / @4xl / @5xl.
// Distribute spare width across content instead of an empty trailing track.
// Keep the header, rows and loading placeholders on the same subgrid tracks.
const GRID_COLS =
  "[--sqc-action-size:1.75rem] pointer-coarse:[--sqc-action-size:2.75rem] gap-x-1 @sm:gap-x-3 " +
  "grid-cols-[0.75rem_minmax(0,1fr)_6rem_var(--sqc-kebab)_0.75rem] " +
  "@2xl:grid-cols-[0.75rem_minmax(200px,3fr)_minmax(10rem,1fr)_var(--sqc-members)_var(--sqc-kebab)_0.75rem] " +
  "@4xl:grid-cols-[0.75rem_minmax(200px,3fr)_minmax(10rem,1fr)_var(--sqc-members)_var(--sqc-creator)_var(--sqc-kebab)_0.75rem] " +
  "@5xl:grid-cols-[0.75rem_minmax(200px,3fr)_minmax(10rem,1fr)_var(--sqc-members)_var(--sqc-creator)_var(--sqc-created)_var(--sqc-kebab)_0.75rem]";

const COLUMN_WIDTHS: Record<SquadColumnKey, number> = {
  members: 176,
  creator: 144,
  created: 104,
};

function columnTrackVars(
  isVisible: (key: SquadColumnKey) => boolean,
  showActions: boolean,
): React.CSSProperties {
  const width = (key: SquadColumnKey) =>
    isVisible(key) ? `minmax(${COLUMN_WIDTHS[key]}px,1fr)` : "0px";
  return {
    "--sqc-members": width("members"),
    "--sqc-creator": width("creator"),
    "--sqc-created": width("created"),
    "--sqc-kebab": showActions ? "var(--sqc-action-size)" : "0px",
  } as React.CSSProperties;
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

// Two-line identity cell — same form as the agents list.
function NameCell({ squad }: { squad: Squad }) {
  const paths = useWorkspacePaths();
  return (
    <ListGridCell className="gap-2 @sm:gap-3">
      <SquadAvatar name={squad.name} initials={squad.name.slice(0, 2)} avatarUrl={squad.avatar_url ? resolvePublicFileUrl(squad.avatar_url) : null} templateKey={squad.template_key} size="lg" />
      <div className="min-w-0 flex-1">
        <AppLink
          href={paths.squadDetail(squad.id)}
          newTabTitle={squad.name}
          {...rowLinkInteractiveProps}
          className="block min-w-0 truncate rounded-sm text-body font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:py-3"
        >
          {squad.name}
        </AppLink>
        {squad.description ? (
          <span title={squad.description} className="block min-w-0 truncate text-caption text-muted-foreground">
            {squad.description}
          </span>
        ) : null}
      </div>
    </ListGridCell>
  );
}

function LeaderCell({
  leaderId,
  leader,
}: {
  leaderId: string;
  leader: Agent | undefined;
}) {
  const paths = useWorkspacePaths();
  const name = leader?.name ?? leaderId.slice(0, 8);
  return (
    <ListGridCell>
      <AppLink
        href={paths.agentDetail(leaderId)}
        newTabTitle={name}
        {...rowLinkInteractiveProps}
        className="flex min-w-0 items-center gap-1.5 rounded-sm text-caption text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        <span aria-hidden="true"><ActorAvatar actorType="agent" actorId={leaderId} size="sm" profileLink={false} /></span>
        <span className="min-w-0 truncate">{name}</span>
      </AppLink>
    </ListGridCell>
  );
}

// Polymorphic member avatar stack (agent + human members), driven by the
// list payload's member_preview / member_count. NOT AgentAvatarStack, which
// is agent-only.
function MembersCell({ squad }: { squad: Squad }) {
  const { t } = useT("squads");
  const preview = squad.member_preview ?? [];
  const count = squad.member_count ?? preview.length;
  if (count === 0) {
    return (
      <ListGridCell className="hidden @2xl:flex">
        <span className="text-caption text-faint-foreground">—</span>
      </ListGridCell>
    );
  }
  const visible = preview.slice(0, 3);
  return (
    <ListGridCell className="hidden gap-2 @2xl:flex">
      <div className="flex items-center -space-x-1.5">
        {visible.map((m) => (
          <span
            key={`${m.member_type}-${m.member_id}`}
            className="inline-flex rounded-full ring-2 ring-background"
          >
            <ActorAvatar
              actorType={m.member_type}
              actorId={m.member_id}
              size="md"
              enableHoverCard={m.member_type === "agent"}
            />
          </span>
        ))}
      </div>
      <span className="whitespace-nowrap text-caption tabular-nums text-muted-foreground">
        {t(($) => $.profile_card.member_count, { count })}
      </span>
    </ListGridCell>
  );
}

// ---------------------------------------------------------------------------
// Archive (= delete) dialog — reuses the existing archive_dialog copy.
// Workspace owner/admin only (backend gate). No restore endpoint exists, so
// once archived a squad is gone from the UI.
// ---------------------------------------------------------------------------

function ArchiveSquadDialog({
  squad,
  open,
  onOpenChange,
}: {
  squad: Squad;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("squads");
  const wsId = useCurrentWorkspace()?.id ?? "";
  const qc = useQueryClient();
  const archive = useMutation({
    mutationFn: () => api.deleteSquad(squad.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) });
      onOpenChange(false);
      toast.success(t(($) => $.archive_dialog.success));
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : String(err)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(($) => $.archive_dialog.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.archive_dialog.description, { name: squad.name })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="pointer-coarse:min-h-11"
            disabled={archive.isPending}
            onClick={() => onOpenChange(false)}
          >
            {t(($) => $.archive_dialog.cancel)}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="pointer-coarse:min-h-11"
            disabled={archive.isPending}
            onClick={() => archive.mutate()}
          >
            {archive.isPending ? (
              <>
                <Loader2 className="mr-1 size-3.5 animate-spin" />
                {t(($) => $.archive_dialog.archiving)}
              </>
            ) : (
              t(($) => $.archive_dialog.confirm)
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SquadRowActions({ squad }: { squad: Squad }) {
  const { t } = useT("squads");
  const { t: tCommon } = useT("common");
  const p = useWorkspacePaths();
  const intentNavigate = useIntentNavigate();
  const [archiveOpen, setArchiveOpen] = useState(false);
  return (
    <span
      {...rowLinkInteractiveProps}
      className="flex items-center"
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={t(($) => $.page.row_menu)}
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:opacity-100 group-focus-within/row:opacity-100 [@media(hover:hover)]:opacity-0 group-hover/row:opacity-100 data-popup-open:bg-accent data-popup-open:opacity-100 data-popup-open:text-accent-foreground pointer-coarse:size-11"
            >
              <MoreHorizontal className="size-4" />
            </button>
          }
        />
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem
            className="pointer-coarse:min-h-11"
            onClick={() =>
              intentNavigate(
                p.squadDetail(squad.id),
                "foreground-tab",
                squad.name,
              )
            }
          >
            <ExternalLink className="size-3.5" />
            {tCommon(($) => $.navigation.open_in_new_tab)}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="pointer-coarse:min-h-11"
            variant="destructive"
            onClick={() => setArchiveOpen(true)}
          >
            <Trash2 className="size-3.5" />
            {t(($) => $.page.archive_action)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ArchiveSquadDialog
        squad={squad}
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
      />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Header + toolbar
// ---------------------------------------------------------------------------

function SquadListHeader({
  sortField,
  sortDirection,
  onSort,
  isColVisible,
}: {
  sortField: SquadSortField;
  sortDirection: ListGridSortDirection;
  onSort: (field: SquadSortField) => void;
  isColVisible: (key: SquadColumnKey) => boolean;
}) {
  const { t } = useT("squads");
  const sorted = (field: SquadSortField) =>
    sortField === field ? sortDirection : false;
  return (
    <ListGridHeader className="pointer-coarse:h-12 pointer-coarse:[&_button]:min-h-11">
      <ListGridHeaderCell sorted={sorted("name")} onSort={() => onSort("name")}>
        {t(($) => $.page.table.name)}
      </ListGridHeaderCell>
      <ListGridHeaderCell>{t(($) => $.page.table.leader)}</ListGridHeaderCell>
      {isColVisible("members") ? (
        <ListGridHeaderCell
          className="hidden @2xl:flex"
          sorted={sorted("members")}
          onSort={() => onSort("members")}
        >
          {t(($) => $.page.table.members)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @2xl:flex" />
      )}
      {isColVisible("creator") ? (
        <ListGridHeaderCell className="hidden @4xl:flex">
          {t(($) => $.page.table.creator)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @4xl:flex" />
      )}
      {isColVisible("created") ? (
        <ListGridHeaderCell
          className="hidden @5xl:flex"
          sorted={sorted("created")}
          onSort={() => onSort("created")}
        >
          {t(($) => $.page.table.created)}
        </ListGridHeaderCell>
      ) : (
        <ListGridHeaderCell className="hidden px-0 @5xl:flex" />
      )}
      {/* kebab track placeholder (track width collapses when no actions) */}
      <span aria-hidden="true" />
    </ListGridHeader>
  );
}

const COLUMN_KEYS: SquadColumnKey[] = ["members", "creator", "created"];
const SORT_FIELDS: SquadSortField[] = ["name", "members", "created"];

interface ActorOption {
  id: string;
  name: string;
  count: number;
}

function SquadListToolbar({
  scope,
  onScopeChange,
  scopeCounts,
  filters,
  onToggleFilter,
  onClearFilters,
  leaderOptions,
  creatorOptions,
  visibleCount,
  totalCount,
  sortField,
  sortDirection,
  onSortFieldChange,
  onSortDirectionChange,
  hiddenColumns,
  onToggleColumn,
}: {
  scope: SquadsScope;
  onScopeChange: (scope: SquadsScope) => void;
  scopeCounts: Record<SquadsScope, number>;
  filters: SquadListFilters;
  onToggleFilter: (key: keyof SquadListFilters, value: string) => void;
  onClearFilters: () => void;
  leaderOptions: ActorOption[];
  creatorOptions: ActorOption[];
  visibleCount: number;
  totalCount: number;
  sortField: SquadSortField;
  sortDirection: ListGridSortDirection;
  onSortFieldChange: (field: SquadSortField) => void;
  onSortDirectionChange: (direction: ListGridSortDirection) => void;
  hiddenColumns: SquadColumnKey[];
  onToggleColumn: (key: SquadColumnKey) => void;
}) {
  const { t } = useT("squads");
  const activeFilterCount =
    (filters.leaders.length > 0 ? 1 : 0) +
    (filters.creators.length > 0 ? 1 : 0);
  const hasActiveFilters = activeFilterCount > 0;
  const countBadge = (n: number) => (
    <span className="ml-auto pl-3 text-caption text-muted-foreground">{n}</span>
  );
  const SCOPE_LABELS: Record<SquadsScope, string> = {
    mine: t(($) => $.scope.mine),
    all: t(($) => $.scope.all),
  };
  const SORT_LABELS: Record<SquadSortField, string> = {
    name: t(($) => $.page.sort_name),
    members: t(($) => $.page.table.members),
    created: t(($) => $.page.table.created),
  };
  const COLUMN_LABELS: Record<SquadColumnKey, string> = {
    members: t(($) => $.page.table.members),
    creator: t(($) => $.page.table.creator),
    created: t(($) => $.page.table.created),
  };
  const sortLabel = SORT_LABELS[sortField];
  const filterSummary = (ids: string[], options: ActorOption[]) => {
    const names = ids.map((id) => options.find((option) => option.id === id)?.name ?? id.slice(0, 8));
    const visibleNames = names.slice(0, 2).join(t(($) => $.toolbar.value_separator));
    return names.length > 2
      ? t(($) => $.toolbar.more_values, { names: visibleNames, count: names.length - 2 })
      : visibleNames;
  };

  return (
    <>
    <div className={PAGE_TOOLBAR}>
      <div className="flex min-w-0 items-center gap-2">
        <div className="hidden shrink-0 items-center gap-1 md:flex">
          {SQUAD_SCOPES.map((s) => (
            <Button
              key={s}
              variant="outline"
              size="sm"
              className={
                scope === s
                  ? "gap-1.5 bg-accent font-semibold text-accent-foreground hover:bg-accent/80 pointer-coarse:min-h-11"
                  : "gap-1.5 text-muted-foreground pointer-coarse:min-h-11"
              }
              aria-pressed={scope === s}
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
                className="min-w-0 shrink gap-1 text-muted-foreground md:hidden pointer-coarse:min-h-11"
              >
                <span className="truncate">{SCOPE_LABELS[scope]}</span>
                <ChevronDown className="size-3 text-muted-foreground" />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-auto">
            <DropdownMenuRadioGroup
              value={scope}
              onValueChange={(value) => onScopeChange(value as SquadsScope)}
            >
              {SQUAD_SCOPES.map((s) => (
                <DropdownMenuRadioItem key={s} value={s} className="pointer-coarse:min-h-11">
                  {SCOPE_LABELS[s]}
                  <span className="ml-2 tabular-nums text-caption text-muted-foreground">
                    {scopeCounts[s]}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

      </div>

      <div className="flex shrink-0 items-center gap-1">
      {/* Filter */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant={hasActiveFilters ? "default" : "outline"}
              aria-label={t(($) => $.toolbar.filter_label)}
              aria-pressed={hasActiveFilters}
              size="sm"
              className={
                hasActiveFilters
                  ? "h-8 w-8 gap-1 px-0 md:w-auto md:px-2.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  : "h-8 w-8 gap-1 px-0 text-muted-foreground md:w-auto md:px-2.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              }
            >
              <Filter className="size-3.5" />
              {hasActiveFilters ? (
                <>
                  <span className="hidden md:inline">
                    {t(($) => $.toolbar.filter_active_count, { count: activeFilterCount })}
                  </span>
                  <span className="tabular-nums md:hidden">{activeFilterCount}</span>
                </>
              ) : (
                <span className="hidden md:inline">{t(($) => $.toolbar.filter_label)}</span>
              )}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="pointer-coarse:min-h-11">
              <span className="flex-1">{t(($) => $.page.table.leader)}</span>
              {filters.leaders.length > 0 && (
                <span className="text-caption font-medium text-primary">{filters.leaders.length}</span>
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-auto min-w-48 overflow-y-auto">
              {leaderOptions.map((o) => (
                <DropdownMenuCheckboxItem
                  key={o.id}
                  checked={filters.leaders.includes(o.id)}
                  onCheckedChange={() => onToggleFilter("leaders", o.id)}
                  className={`${FILTER_ITEM_CLASS} pointer-coarse:min-h-11`}
                >
                  <HoverCheck checked={filters.leaders.includes(o.id)} />
                  <ActorAvatar actorType="agent" actorId={o.id} size="sm" />
                  <span className="min-w-0 truncate">{o.name}</span>
                  {countBadge(o.count)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="pointer-coarse:min-h-11">
              <span className="flex-1">{t(($) => $.page.table.creator)}</span>
              {filters.creators.length > 0 && (
                <span className="text-caption font-medium text-primary">{filters.creators.length}</span>
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-auto min-w-48 overflow-y-auto">
              {creatorOptions.map((o) => (
                <DropdownMenuCheckboxItem
                  key={o.id}
                  checked={filters.creators.includes(o.id)}
                  onCheckedChange={() => onToggleFilter("creators", o.id)}
                  className={`${FILTER_ITEM_CLASS} pointer-coarse:min-h-11`}
                >
                  <HoverCheck checked={filters.creators.includes(o.id)} />
                  <ActorAvatar actorType="member" actorId={o.id} size="sm" />
                  <span className="min-w-0 truncate">{o.name}</span>
                  {countBadge(o.count)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>

      {hasActiveFilters && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          aria-label={t(($) => $.toolbar.clear_filters)}
          title={t(($) => $.toolbar.clear_filters)}
          onClick={onClearFilters}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      )}

      {/* Display settings */}
      <Popover>
        <Tooltip>
          <PopoverTrigger
            render={
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t(($) => $.toolbar.display)}
                    className="h-8 w-8 gap-1 px-0 text-muted-foreground md:w-auto md:px-2.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  >
                    <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                    <span className="hidden md:inline">{t(($) => $.toolbar.display)}</span>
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
                      className="flex-1 justify-between text-caption pointer-coarse:min-h-11"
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
                      onSortFieldChange(v as SquadSortField)
                    }
                  >
                    {SORT_FIELDS.map((field) => (
                      <DropdownMenuRadioItem key={field} value={field} className="pointer-coarse:min-h-11">
                        {SORT_LABELS[field]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="outline"
                size="icon-sm"
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                onClick={() =>
                  onSortDirectionChange(
                    sortDirection === "asc" ? "desc" : "asc",
                  )
                }
                aria-label={
                  sortDirection === "asc"
                    ? t(($) => $.toolbar.direction_desc)
                    : t(($) => $.toolbar.direction_asc)
                }
                title={
                  sortDirection === "asc"
                    ? t(($) => $.toolbar.direction_desc)
                    : t(($) => $.toolbar.direction_asc)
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
                  className="flex cursor-pointer items-center justify-between pointer-coarse:min-h-11"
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
            <p className="mt-2 text-caption text-muted-foreground">
              {t(($) => $.toolbar.responsive_columns)}
            </p>
          </div>
        </PopoverContent>
      </Popover>
      </div>
    </div>
    {hasActiveFilters && (
      <div role="status" aria-atomic="true" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 text-caption text-muted-foreground">
        {filters.leaders.length > 0 && (
          <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">
            {t(($) => $.toolbar.filter_summary, { label: t(($) => $.page.table.leader), names: filterSummary(filters.leaders, leaderOptions) })}
          </span>
        )}
        {filters.creators.length > 0 && (
          <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">
            {t(($) => $.toolbar.filter_summary, { label: COLUMN_LABELS.creator, names: filterSummary(filters.creators, creatorOptions) })}
          </span>
        )}
        <span className="tabular-nums">
          {t(($) => $.toolbar.result_count, { visible: visibleCount, count: totalCount })}
        </span>
      </div>
    )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function SquadsPage() {
  const { t } = useT("squads");
  const workspace = useCurrentWorkspace();
  const wsId = workspace?.id ?? "";
  const p = useWorkspacePaths();
  const rowLink = useRowLink();
  const navigation = useNavigation();
  const legacyTemplateView = navigation.searchParams.get("view") === "templates";
  const marketPath = p.marketplace();
  const { hash, replace, searchParams } = navigation;
  useEffect(() => {
    if (!legacyTemplateView) return;
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("view");
    nextSearchParams.set("type", "squad-templates");
    replace(currentPath({ pathname: marketPath, searchParams: nextSearchParams, hash }));
  }, [legacyTemplateView, marketPath, replace, searchParams, hash]);
  const currentUser = useAuthStore((s) => s.user);

  const { data: squads = [], isSuccess, isRefetching, error: listError, refetch: refetchSquads } = useQuery({
    ...squadListOptions(wsId),
    enabled: !!wsId && !legacyTemplateView,
  });
  const { data: agents = [] } = useQuery({ ...agentListOptions(wsId), enabled: !!wsId && !legacyTemplateView });
  const { data: members = [] } = useQuery({ ...memberListOptions(wsId), enabled: !!wsId && !legacyTemplateView });
  const showWelcome = isSuccess && squads.length === 0;

  const agentsById = useMemo(() => {
    const m = new Map<string, Agent>();
    for (const a of agents) m.set(a.id, a);
    return m;
  }, [agents]);

  const membersById = useMemo(() => {
    const m = new Map<string, MemberWithUser>();
    for (const mem of members) m.set(mem.user_id, mem);
    return m;
  }, [members]);

  const isWorkspaceAdmin = useMemo(() => {
    if (!currentUser) return false;
    const me = members.find((mem: MemberWithUser) => mem.user_id === currentUser.id);
    return me?.role === "owner" || me?.role === "admin";
  }, [members, currentUser]);

  const scope = useSquadsViewStore((s) => s.scope);
  const setScope = useSquadsViewStore((s) => s.setScope);
  const sortField = useSquadsViewStore((s) => s.sortField);
  const sortDirection = useSquadsViewStore((s) => s.sortDirection);
  const hiddenColumns = useSquadsViewStore((s) => s.hiddenColumns);
  const handleSort = useSquadsViewStore((s) => s.toggleSort);
  const handleSortFieldSelect = useSquadsViewStore((s) => s.setSortField);
  const setSortDirection = useSquadsViewStore((s) => s.setSortDirection);
  const toggleColumn = useSquadsViewStore((s) => s.toggleColumn);
  const filters = useSquadsViewStore((s) => s.filters);
  const toggleFilter = useSquadsViewStore((s) => s.toggleFilter);
  const clearFilters = useSquadsViewStore((s) => s.clearFilters);

  const isColVisible = (key: SquadColumnKey) => !hiddenColumns.includes(key);

  const scopeCounts = useMemo<Record<SquadsScope, number>>(() => {
    let mine = 0;
    if (currentUser) {
      for (const s of squads) if (s.creator_id === currentUser.id) mine++;
    }
    return { mine, all: squads.length };
  }, [squads, currentUser]);

  // Rows within the current scope, unfiltered — filter option lists + the
  // "n / total" denominator derive from this.
  const scopeRows = useMemo<Squad[]>(() => {
    return squads.filter((s) => {
      if (scope === "mine") {
        return !!currentUser && s.creator_id === currentUser.id;
      }
      return true;
    });
  }, [squads, scope, currentUser]);

  const leaderOptions = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number }>();
    for (const s of scopeRows) {
      const e = m.get(s.leader_id);
      if (e) e.count += 1;
      else
        m.set(s.leader_id, {
          id: s.leader_id,
          name: agentsById.get(s.leader_id)?.name ?? s.leader_id.slice(0, 8),
          count: 1,
        });
    }
    for (const id of filters.leaders) {
      if (!m.has(id)) m.set(id, { id, name: agentsById.get(id)?.name ?? id.slice(0, 8), count: 0 });
    }
    return [...m.values()];
  }, [scopeRows, agentsById, filters.leaders]);

  const creatorOptions = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number }>();
    for (const s of scopeRows) {
      const e = m.get(s.creator_id);
      if (e) e.count += 1;
      else
        m.set(s.creator_id, {
          id: s.creator_id,
          name: membersById.get(s.creator_id)?.name ?? s.creator_id.slice(0, 8),
          count: 1,
        });
    }
    for (const id of filters.creators) {
      if (!m.has(id)) m.set(id, { id, name: membersById.get(id)?.name ?? id.slice(0, 8), count: 0 });
    }
    return [...m.values()];
  }, [scopeRows, membersById, filters.creators]);

  const rows = useMemo<Squad[]>(() => {
    const inScope = scopeRows.filter((s) => {
      if (filters.leaders.length > 0 && !filters.leaders.includes(s.leader_id)) {
        return false;
      }
      if (
        filters.creators.length > 0 &&
        !filters.creators.includes(s.creator_id)
      ) {
        return false;
      }
      return true;
    });
    const dir = sortDirection === "asc" ? 1 : -1;
    const sorted = [...inScope];
    sorted.sort((a, b) => {
      if (sortField === "members") {
        const av = a.member_count ?? a.member_preview?.length ?? 0;
        const bv = b.member_count ?? b.member_preview?.length ?? 0;
        return (av - bv) * dir || a.name.localeCompare(b.name);
      }
      if (sortField === "created") {
        return (
          (Date.parse(a.created_at) - Date.parse(b.created_at)) * dir
        );
      }
      return a.name.localeCompare(b.name) * dir;
    });
    return sorted;
  }, [scopeRows, filters, sortField, sortDirection]);

  // Reserve the row-actions (kebab) track when the current user can manage at
  // least one visible squad. Workspace admins manage all squads; a regular
  // member manages the squads they created (MUL-4223).
  const canManageAnyRow = useMemo(
    () =>
      isWorkspaceAdmin ||
      (!!currentUser && rows.some((s) => s.creator_id === currentUser.id)),
    [isWorkspaceAdmin, rows, currentUser],
  );

  if (legacyTemplateView) return null;

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <CollectionPageHeader guide={{ id: "squads" }}
        icon={Users}
        title={t(($) => $.page.title)}
        count={squads.length}
        refreshing={isSuccess && isRefetching}
        description={t(($) => $.page.tagline)}
        learnMore={{ href: p.docsPage(DOCS_SLUGS.squads), label: t(($) => $.page.learn_more) }}
        actions={showWelcome ? undefined : (
          <Button
            size="sm"
            className="pointer-coarse:min-h-11"
            render={<AppLink href={p.newSquad()} />}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {t(($) => $.page.new_button)}
          </Button>
        )}
      />
      {listError ? (
        <CollectionPageState
          role="alert"
          tone="destructive"
          icon={AlertCircle}
          title={t(($) => $.page.list_error)}
          actions={<Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => void refetchSquads()}>{t(($) => $.catalog.retry)}</Button>}
        />
      ) : !isSuccess ? (
        <PageLoading><LoadingSkeleton /></PageLoading>
      ) : showWelcome ? (
        <SquadWelcome key={wsId} />
      ) : (
        <>
          <SquadListToolbar
            scope={scope}
            onScopeChange={setScope}
            scopeCounts={scopeCounts}
            filters={filters}
            onToggleFilter={toggleFilter}
            onClearFilters={clearFilters}
            leaderOptions={leaderOptions}
            creatorOptions={creatorOptions}
            visibleCount={rows.length}
            totalCount={scopeRows.length}
            sortField={sortField}
            sortDirection={sortDirection}
            onSortFieldChange={handleSortFieldSelect}
            onSortDirectionChange={setSortDirection}
            hiddenColumns={hiddenColumns}
            onToggleColumn={toggleColumn}
          />
          <div className="min-h-0 flex-1 overflow-auto @container">
            <ListGrid
              className={GRID_COLS}
              style={{
                ...columnTrackVars(isColVisible, canManageAnyRow),
                paddingBottom: LIST_GRID_BOTTOM_CLEARANCE,
              }}
            >
              <SquadListHeader
                sortField={sortField}
                sortDirection={sortDirection}
                onSort={handleSort}
                isColVisible={isColVisible}
              />
              {rows.length === 0 ? (
                <div className="col-span-full py-16 text-center text-body text-muted-foreground">
                  {t(($) => $.page.no_matches)}
                </div>
              ) : (
                rows.map((squad) => (
                  <ListGridRow
                    key={squad.id}
                    className="h-14 cursor-pointer pointer-coarse:h-auto pointer-coarse:min-h-18 pointer-coarse:py-1"
                    {...rowLink(p.squadDetail(squad.id), squad.name)}
                  >
                    <NameCell squad={squad} />
                    <LeaderCell
                      leaderId={squad.leader_id}
                      leader={agentsById.get(squad.leader_id)}
                    />
                    {isColVisible("members") ? (
                      <MembersCell squad={squad} />
                    ) : (
                      <ListGridCell className="hidden px-0 @2xl:flex" />
                    )}
                    {isColVisible("creator") ? (
                      <ListGridCell className="hidden @4xl:flex">
                        <AppLink
                          href={p.memberDetail(squad.creator_id)}
                          newTabTitle={membersById.get(squad.creator_id)?.name ?? squad.creator_id.slice(0, 8)}
                          {...rowLinkInteractiveProps}
                          className="flex min-w-0 items-center gap-1.5 rounded-sm text-caption text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                        >
                          <span aria-hidden="true"><ActorAvatar actorType="member" actorId={squad.creator_id} size="sm" profileLink={false} /></span>
                          <span className="min-w-0 truncate">
                            {membersById.get(squad.creator_id)?.name ?? squad.creator_id.slice(0, 8)}
                          </span>
                        </AppLink>
                      </ListGridCell>
                    ) : (
                      <ListGridCell className="hidden px-0 @4xl:flex" />
                    )}
                    {isColVisible("created") ? (
                      <ListGridCell className="hidden whitespace-nowrap text-caption tabular-nums text-muted-foreground @5xl:flex">
                        {new Date(squad.created_at).toLocaleDateString()}
                      </ListGridCell>
                    ) : (
                      <ListGridCell className="hidden px-0 @5xl:flex" />
                    )}
                    <ListGridCell className="justify-end px-0">
                      {isWorkspaceAdmin ||
                      (!!currentUser && squad.creator_id === currentUser.id) ? (
                        <SquadRowActions squad={squad} />
                      ) : null}
                    </ListGridCell>
                  </ListGridRow>
                ))
              )}
            </ListGrid>
          </div>
        </>
      )}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="min-h-0 flex-1 overflow-auto @container">
      <ListGrid
        className={GRID_COLS}
        style={columnTrackVars(
          (key) => !SQUAD_DEFAULT_HIDDEN_COLUMNS.includes(key),
          true,
        )}
      >
        <ListGridHeader>
          <ListGridHeaderCell>
            <Skeleton className="h-3 w-12" />
          </ListGridHeaderCell>
          <ListGridHeaderCell>
            <Skeleton className="h-3 w-12" />
          </ListGridHeaderCell>
          <ListGridHeaderCell className="hidden @2xl:flex">
            <Skeleton className="h-3 w-12" />
          </ListGridHeaderCell>
          <ListGridHeaderCell className="hidden @4xl:flex">
            <Skeleton className="h-3 w-12" />
          </ListGridHeaderCell>
          <ListGridHeaderCell className="hidden @5xl:flex">
            <Skeleton className="h-3 w-12" />
          </ListGridHeaderCell>
          <span aria-hidden="true" />
        </ListGridHeader>
        {Array.from({ length: 4 }).map((_, i) => (
          <ListGridRow key={i} className="h-14 hover:bg-transparent">
            <ListGridCell className="gap-3">
              <Skeleton className="size-8 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-32 max-w-full" />
                <Skeleton className="h-3 w-48 max-w-full" />
              </div>
            </ListGridCell>
            <ListGridCell className="gap-1.5">
              <Skeleton className="size-5 rounded-full" />
              <Skeleton className="h-3 w-16" />
            </ListGridCell>
            <ListGridCell className="hidden @2xl:flex">
              <Skeleton className="h-5 w-16" />
            </ListGridCell>
            <ListGridCell className="hidden gap-1.5 @4xl:flex">
              <Skeleton className="size-5 rounded-full" />
              <Skeleton className="h-3 w-16" />
            </ListGridCell>
            <ListGridCell className="hidden @5xl:flex">
              <Skeleton className="h-3 w-16" />
            </ListGridCell>
            <span aria-hidden="true" />
          </ListGridRow>
        ))}
      </ListGrid>
    </div>
  );
}
