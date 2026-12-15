"use client";
import { PageLoading } from "../common/page-loading";
import { openConversion, useCollaborationScope } from "@multica/core/collaboration";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { toast } from "sonner";
import { DOCS_SLUGS } from "@multica/core/docs";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember } from "@multica/core/permissions";
import {
  isEditableShortcutTarget,
  isPortalLayerShortcutTarget,
} from "@multica/core/shortcuts";
import {
  triageSettingsOptions,
  triageCountsOptions,
  triageListOptions,
  triageDetailOptions,
  triageHistoryOptions,
  type TriageListParams,
  type TriageItem,
  type TriageActionName,
  type TriageActionResult,
} from "@multica/core/triage";
import { memberListOptions } from "@multica/core/workspace/queries";
import {
  ArrowLeft,
  ChevronDown,
  Inbox,
  Plus,
  Upload,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { cn } from "@multica/ui/lib/utils";
import { ErrorBoundary } from "@multica/ui/components/common/error-boundary";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@multica/ui/components/ui/resizable";
import { AppLink, useNavigation } from "../navigation";
import { CollectionPageHeader } from "../layout/collection-page";
import { PAGE_GUTTER } from "../layout/page-header";
import { PriorityIcon } from "../issues/components/priority-icon";
import { IssueDetail } from "../issues/components/issue-detail";
import { useT } from "../i18n";
import { TriageCreateDialog } from "./triage-create-dialog";
import { TriageActionDialog } from "./triage-action-dialog";
import { TriageBatchDialog } from "./triage-batch-dialog";
import { TriageImportDialog } from "./triage-import-dialog";
import {
  TriageItemHistory,
  TriageExecutionStatus,
  TriageDuplicateTarget,
} from "./triage-history";
import { TriageHistoryTimeline } from "./triage-history-timeline";
import { TriageHistoryFilterSummary } from "./triage-history-filter-summary";
import { TriageSelect } from "./triage-fields";
import { TriageFilters } from "./triage-filters";
import { TriageWelcome } from "./triage-welcome";
import { useTriageRoute } from "./use-triage-route";
import {
  nextTriageSelection,
  TRIAGE_CONTROL,
  TRIAGE_HISTORY_FILTER_KEYS,
  triageHistoryFilters,
} from "./triage-ui";

const EMPTY_TRIAGE_ITEMS: TriageItem[] = [];

function isTriageUnavailable(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

function TriageLoadError({ message, isFetching, onRetry }: {
  message: string;
  isFetching: boolean;
  onRetry?: () => void;
}) {
  const { t } = useT("triage");
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-3 px-4 py-3 text-body">
      <p>{message}</p>
      {onRetry && <Button variant="outline" className={TRIAGE_CONTROL} disabled={isFetching} onClick={onRetry}>
        {isFetching ? t(($) => $.retrying) : t(($) => $.retry)}
      </Button>}
    </div>
  );
}

const VIEWS = ["ready", "all", "snoozed", "history"] as const;
const FILTERS = [
  "source",
  "priority",
  "project_id",
  "label_id",
  "reviewer_id",
  "creator_id",
  "entered_after",
  "entered_before",
  "result",
  "processed_by",
  "processed_after",
  "processed_before",
] as const;

export function TriagePage() {
  const wsId = useWorkspaceId();
  return <TriageWorkspacePage key={wsId} wsId={wsId} />;
}

function TriageWorkspacePage({ wsId }: { wsId: string }) {
  const { t, i18n } = useT("triage");
  const { t: tc } = useT("collaboration");
  const scope = useCollaborationScope();
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const { params, changeParams, replaceParams } = useTriageRoute(
    navigation,
    paths.triage(),
  );
  const compact = useIsCompact();
  const settings = useQuery(triageSettingsOptions(wsId));
  const { role } = useCurrentMember(wsId);
  const supported = settings.data?.supported === true;
  const enabled = settings.data?.enabled === true;
  const view = VIEWS.find((v) => v === params.get("view")) ?? "ready";
  const selectedId = params.get("issue") ?? "";
  const search = params.get("q") ?? "";
  const q = useDeferredValue(search);
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const sort =
    params.get("sort") === "newest"
      ? "newest"
      : params.get("sort") === "priority"
        ? "priority"
        : "oldest";
  const filters = Object.fromEntries(
    FILTERS.flatMap((key) =>
      params.get(key) ? [[key, params.get(key)!]] : [],
    ),
  );
  const queryParams: TriageListParams = {
    ...filters,
    q,
    view,
    sort,
    offset,
    limit: 50,
  };
  const list = useQuery({
    ...triageListOptions(wsId, queryParams),
    enabled: supported && enabled && view !== "history",
  });
  const counts = useQuery({ ...triageCountsOptions(wsId), enabled: supported });
  const history = useQuery({
    ...triageHistoryOptions(wsId, { q, ...filters, offset, limit: 50 }),
    enabled: supported && view === "history",
  });
  const detail = useQuery({
    ...triageDetailOptions(wsId, selectedId),
    enabled: supported && !!selectedId,
  });
  const listUnavailable = isTriageUnavailable(list.error);
  const historyUnavailable = isTriageUnavailable(history.error);
  const accessLost = isTriageUnavailable(settings.error) || (view === "history" ? historyUnavailable : listUnavailable);
  const canReview = enabled && role !== null && !accessLost;
  const listFailed = list.isError || (list.isFetching && list.errorUpdatedAt > list.dataUpdatedAt);
  const historyFailed = history.isError || (history.isFetching && history.errorUpdatedAt > history.dataUpdatedAt);
  const settingsFailed = settings.isError || (settings.isFetching && settings.errorUpdatedAt > settings.dataUpdatedAt);
  const hasListData = list.data !== undefined && !listUnavailable;
  const hasHistoryData = history.data !== undefined && !historyUnavailable;
  const { data: members = [] } = useQuery(memberListOptions(wsId));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState<{ batchId?: string } | null>(
    null,
  );
  const importSelection = params.get("batch")
    ? { batchId: params.get("batch")! }
    : importOpen;
  const [batchOpen, setBatchOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<TriageActionName | null>(null);
  const queueRef = useRef<HTMLDivElement>(null);
  const queueScrollRef = useRef(0);
  const historyScrollRef = useRef(0);
  const emptyRef = useRef<HTMLHeadingElement>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const rows = listUnavailable ? EMPTY_TRIAGE_ITEMS : (list.data?.items ?? EMPTY_TRIAGE_ITEMS);
  const filtered = !!search || !!q || FILTERS.some((key) => params.has(key));
  const readyQueueHome = view === "ready" && offset === 0 && !selectedId && !importSelection?.batchId;
  const readyQueueEmpty = readyQueueHome && !filtered && list.isSuccess && !list.isPlaceholderData &&
    !listFailed && list.data.total === 0 && rows.length === 0;
  const onlySnoozed = readyQueueEmpty && (list.data?.counts.snoozed ?? 0) > 0;
  const canCheckReviewHistory = supported && canReview && settings.isSuccess && !settings.isPlaceholderData &&
    !settingsFailed && readyQueueEmpty && list.data?.counts.pending === 0 &&
    !(counts.isSuccess && counts.data.pending > 0);
  const welcomeHistory = useQuery({
    ...triageHistoryOptions(wsId, { limit: 1 }),
    enabled: canCheckReviewHistory,
    // Keep the confirmed state stable between reads, but drop it immediately
    // when a Triage mutation or realtime event invalidates the snapshot.
    staleTime: Infinity,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const historyTotal = canCheckReviewHistory && welcomeHistory.isSuccess && !welcomeHistory.isPlaceholderData &&
    !welcomeHistory.isStale ? welcomeHistory.data.total : undefined;
  const showWelcome = historyTotal === 0 && !filtersOpen && sort === "oldest";
  const hasReviewHistory = historyTotal !== undefined && historyTotal > 0;
  const item = accessLost || isTriageUnavailable(detail.error) ? undefined : detail.data;
  const pending = item?.issue.admission_status === "pending";
  const focusRow = (id: string) => setFocusTarget(id);
  const openCreate = () => setCreateOpen(true);
  const openImport = () => setImportOpen({});
  const selectView = (nextView: (typeof VIEWS)[number], focusTab = false) => {
    setSelected(new Set());
    changeParams({ view: nextView, offset: "", issue: "" });
    if (focusTab) document.getElementById(`triage-view-${nextView}`)?.focus();
  };
  useEffect(() => {
    if (!accessLost) return;
    setSelected(new Set());
    setAction(null);
    setBatchOpen(false);
  }, [accessLost]);
  useEffect(() => {
    if (focusTarget === null || action !== null) return;
    const button = [
      ...(queueRef.current?.querySelectorAll<HTMLButtonElement>(
        "[data-triage-row]",
      ) ?? []),
    ].find((el) => el.dataset.triageRow === focusTarget);
    const target = button ?? (rows.length === 0 ? emptyRef.current : null);
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      target.focus();
      setFocusTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [action, focusTarget, rows]);
  const afterDecision = (result: TriageActionResult) => {
    if (result.action.execution_status === "queued" && result.action.task_id) toast.success(t(($) => $.execution_queued));
    setSelected((old) => {
      const next = new Set(old);
      next.delete(result.item.issue.id);
      return next;
    });
    if (
      result.action.execution_status === "failed" ||
      result.action.execution_status === "pending" ||
      result.action.action === "assign_reviewer" ||
      result.action.action === "reopen" ||
      result.action.action === "unsnooze"
    )
      return;
    const next = nextTriageSelection(
      rows.map((row) => row.issue.id),
      result.item.issue.id,
    );
    changeParams({ issue: next });
    focusRow(next);
  };
  const historyFilters = triageHistoryFilters(params);
  const clearHistoryFilters = () =>
    changeParams(
      Object.fromEntries(
        [...TRIAGE_HISTORY_FILTER_KEYS, "offset"].map((key) => [key, ""]),
      ),
    );
  const total =
    view === "history" ? (history.data?.total ?? 0) : (list.data?.total ?? 0);
  const filterControls = (
    <>
      <div
        className={cn(
          "flex shrink-0 gap-2 px-4 py-3",
          view === "history" ? "items-center" : "flex-col",
        )}
      >
        <Input
          className={cn("min-w-0", TRIAGE_CONTROL)}
          aria-label={t(($) => $.search)}
          placeholder={t(($) => $.search)}
          value={search}
          onChange={(event) => {
            setSelected(new Set());
            changeParams({ q: event.target.value, offset: "" });
          }}
        />
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant={filtersOpen ? "secondary" : "outline"}
            className={TRIAGE_CONTROL}
            aria-label={t(($) => $.filters)}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <SlidersHorizontal className="size-4" aria-hidden="true" />
            {t(($) => $.filters)}
          </Button>
          {view !== "history" && (
            <div className="min-w-0 flex-1">
              <TriageSelect
                label={t(($) => $.sort)}
                value={sort}
                onChange={(value) => changeParams({ sort: value, offset: "" })}
                options={[
                  { value: "oldest", label: t(($) => $.oldest) },
                  { value: "newest", label: t(($) => $.newest) },
                  { value: "priority", label: t(($) => $.priority_sort) },
                ]}
              />
            </div>
          )}
        </div>
      </div>
      {view === "history" && (
        <TriageHistoryFilterSummary
          filters={historyFilters}
          members={members}
          onClear={clearHistoryFilters}
        />
      )}
      {filtersOpen && (
        <div
          className={cn(
            "min-h-0 overflow-y-auto",
            view !== "history" && "max-h-72 [&>div]:grid-cols-1",
          )}
        >
          <TriageFilters
            wsId={wsId}
            params={params}
            history={view === "history"}
            onChange={(key, value) => {
              setSelected(new Set());
              changeParams({ [key]: value, offset: "" });
            }}
          />
        </div>
      )}
    </>
  );
  const queue = (
    <div
      ref={queueRef}
      role="region"
      aria-label={t(($) => $.queue_label)}
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-col"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          action ||
          batchOpen ||
          createOpen ||
          importSelection ||
          isEditableShortcutTarget(event.target) ||
          (event.target instanceof Element &&
            event.target.closest('[role="combobox"]')) ||
          isPortalLayerShortcutTarget(event.target)
        )
          return;
        if (
          !queueRef.current?.contains(document.activeElement) ||
          document.querySelector(
            '[role="dialog"], [role="alertdialog"], [data-base-ui-portal]',
          )
        )
          return;
        const key = event.key.toLowerCase();
        if (key === "j" || key === "k") {
          event.preventDefault();
          const index = rows.findIndex((row) => row.issue.id === selectedId);
          const next =
            rows[
              Math.max(
                0,
                Math.min(rows.length - 1, index + (key === "j" ? 1 : -1)),
              )
            ];
          if (next) {
            changeParams({ issue: next.issue.id });
            focusRow(next.issue.id);
          }
        }
        if (!canReview) return;
        if (key === "c") {
          event.preventDefault();
          openCreate();
        }
        if (!pending) return;
        const actionKey: Record<string, TriageActionName> = {
          "1": "accept",
          "2": "duplicate",
          "3": "reject",
          h: "snooze",
        };
        if (actionKey[key]) {
          event.preventDefault();
          setAction(actionKey[key]);
        }
      }}
    >
      {filterControls}
      {selected.size > 0 && !accessLost && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border p-3">
          <span className="text-caption">
            {t(($) => $.selected, { count: selected.size })}
          </span>
          <Button
            variant="outline"
            className={TRIAGE_CONTROL}
            disabled={!canReview}
            onClick={() => setBatchOpen(true)}
          >
            {t(($) => $.batch)}
          </Button>
        </div>
      )}
      {listFailed && (
        <TriageLoadError
          message={listUnavailable ? t(($) => $.access_denied) : hasListData ? t(($) => $.queue_refresh_failed) : t(($) => $.queue_load_failed)}
          isFetching={list.isFetching}
          onRetry={listUnavailable ? undefined : () => void list.refetch()}
        />
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto border-t border-surface-border"
        ref={(node) => {
          if (node) node.scrollTop = queueScrollRef.current;
        }}
        onScroll={(event) => {
          queueScrollRef.current = event.currentTarget.scrollTop;
        }}
      >
        {list.isPending && !listFailed && enabled ? (
          <PageLoading label={t(($) => $.loading)}>
            <p className="p-6" role="status">
              {t(($) => $.loading)}
            </p>
          </PageLoading>
        ) : listFailed && !hasListData ? null : rows.length === 0 ? (
          <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
            <Inbox
              className="size-7 text-muted-foreground"
              aria-hidden="true"
            />
            <h2 ref={emptyRef} tabIndex={-1} className="text-body font-medium">
              {filtered
                ? t(($) => $.no_matches)
                : onlySnoozed
                  ? t(($) => $.only_snoozed)
                  : readyQueueEmpty
                    ? t(($) => $.ready_empty)
                    : t(($) => $.empty)}
            </h2>
            <p className="max-w-xs text-caption text-muted-foreground">
              {t(($) => $.empty_description)}
            </p>
            {filtered ? (
              <Button
                variant="outline"
                onClick={() => {
                  const next = new URLSearchParams();
                  next.set("view", view);
                  replaceParams(next);
                }}
              >
                {t(($) => $.clear_filters)}
              </Button>
            ) : onlySnoozed || hasReviewHistory ? (
              <Button
                variant="outline"
                className={TRIAGE_CONTROL}
                onClick={() => selectView(onlySnoozed ? "snoozed" : "history", true)}
              >
                {t(($) => onlySnoozed ? $.view_snoozed : $.view_history)}
              </Button>
            ) : null}
          </div>
        ) : (
          rows.map((row) => {
            const reviewer = members.find((m) => m.user_id === row.reviewer_id);
            return (
              <div
                key={row.issue.id}
                className={cn(
                  "flex items-start gap-2 border-b border-surface-border px-4 py-1 hover:bg-accent/50",
                  selectedId === row.issue.id &&
                    "bg-accent text-accent-foreground hover:bg-accent",
                )}
              >
                <div className="flex min-h-11 items-center">
                  <Checkbox
                    checked={selected.has(row.issue.id)}
                    aria-label={t(($) => $.select_task, {
                      title: row.issue.title,
                    })}
                    disabled={!canReview}
                    onCheckedChange={(checked) =>
                      setSelected((old) => {
                        const next = new Set(old);
                        if (checked) next.add(row.issue.id);
                        else next.delete(row.issue.id);
                        return next;
                      })
                    }
                  />
                </div>
                <button
                  type="button"
                  data-triage-row={row.issue.id}
                  aria-label={`${row.issue.identifier} ${row.issue.title}`}
                  aria-pressed={selectedId === row.issue.id}
                  className="min-h-11 min-w-0 flex-1 space-y-1 rounded-md py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => changeParams({ issue: row.issue.id })}
                >
                  <span
                    className={cn(
                      "block break-words text-body font-medium",
                      selectedId === row.issue.id && "font-semibold",
                    )}
                  >
                    {row.issue.title}
                  </span>
                  <span className="block text-caption text-muted-foreground">
                    {row.issue.identifier} ·{" "}
                    {row.source === "csv"
                      ? t(($) => $.csv)
                      : row.source === "manual"
                        ? t(($) => $.manual)
                        : row.source}{" "}
                    ·{" "}
                    {new Date(row.entered_at).toLocaleDateString(i18n.language)}
                  </span>
                  {((row.issue.priority && row.issue.priority !== "none") ||
                    row.reviewer_id) && (
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
                      {row.issue.priority && row.issue.priority !== "none" && (
                        <span className="inline-flex items-center gap-1.5">
                          <PriorityIcon priority={row.issue.priority} />
                          {t(($) => $.priorities[row.issue.priority])}
                        </span>
                      )}
                      {row.reviewer_id && (
                        <span className="break-words">
                          {row.reviewer_valid
                            ? t(($) => $.reviewer_name, {
                                name: reviewer?.name ?? t(($) => $.unknown),
                              })
                            : t(($) => $.invalid_reviewer)}
                        </span>
                      )}
                    </span>
                  )}
                  {row.snoozed_until && (
                    <span className="block text-caption text-muted-foreground">
                      {t(($) => $.snoozed_until, {
                        date: new Date(row.snoozed_until).toLocaleString(
                          i18n.language,
                        ),
                      })}
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
      <Pagination
        offset={offset}
        total={total}
        onChange={(next) => {
          setSelected(new Set());
          changeParams({ offset: String(next) });
        }}
      />
    </div>
  );
  const reviewer = members.find((member) => member.user_id === item?.reviewer_id);
  const reviewerLabel =
    item?.reviewer_id && item.reviewer_valid !== true
      ? t(($) => $.invalid_reviewer)
      : t(($) => $.reviewer_name, {
          name: item?.reviewer_id
            ? (reviewer?.name ?? t(($) => $.unknown))
            : t(($) => $.unassigned),
        });
  const admissionLabels: Record<string, string> = {
    pending: t(($) => $.pending),
    accepted: t(($) => $.accepted),
    rejected: t(($) => $.rejected),
    duplicate: t(($) => $.marked_duplicate),
    not_required: t(($) => $.not_required),
  };
  const reviewContext = item ? (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-muted px-2 py-1 text-caption font-medium">
          {admissionLabels[item.issue.admission_status] ?? t(($) => $.unknown)}
        </span>
        <span className="text-caption text-muted-foreground">
          {t(($) => $.round, { round: item.round })} ·{" "}
          {item.source === "csv" ? t(($) => $.csv) : t(($) => $.manual)}
        </span>
        {item.issue.priority && item.issue.priority !== "none" && (
          <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
            <PriorityIcon priority={item.issue.priority} />
            {t(($) => $.priorities[item.issue.priority])}
          </span>
        )}
        {pending && canReview ? (
          <Button
            variant="ghost"
            className={cn(
              TRIAGE_CONTROL,
              "h-auto max-w-full whitespace-normal text-left text-caption text-muted-foreground",
            )}
            aria-label={t(($) => $.assign_reviewer)}
            onClick={() => setAction("assign_reviewer")}
          >
            {reviewerLabel}
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </Button>
        ) : item.reviewer_id ? (
          <span className="break-words text-caption text-muted-foreground">
            {reviewerLabel}
          </span>
        ) : null}
      </div>
      {item.filename && (
        <p className="break-all text-caption text-muted-foreground">
          {item.filename} ·{" "}
          {t(($) => $.row_number, { row: item.row_number })}
        </p>
      )}
      {item.snoozed_until && (
        <p className="text-caption">
          {t(($) => $.snoozed_until, {
            date: new Date(item.snoozed_until).toLocaleString(
              i18n.language,
              { timeZoneName: "short" },
            ),
          })}
        </p>
      )}
      {item.duplicate_identifier && (
        <TriageDuplicateTarget
          wsId={wsId}
          identifier={item.duplicate_identifier}
          issueId={item.duplicate_issue_id}
        />
      )}
      <TriageExecutionStatus wsId={wsId} issueId={item.issue.id} />
      <details>
        <summary className="min-h-8 cursor-pointer rounded-sm text-caption text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11">
          {t(($) => $.history)}
        </summary>
        <div className="max-h-64 space-y-4 overflow-y-auto break-words pb-1 pr-2 pt-2">
          <p className="text-caption text-muted-foreground">
            {t(($) => $.first_entered, {
              date: new Date(item.first_entered_at).toLocaleString(
                i18n.language,
              ),
            })}
          </p>
          {item.external_id && (
            <p className="text-caption">
              {t(($) => $.external_id)}: {item.external_id}
            </p>
          )}
          {item.source_url && /^https?:\/\//i.test(item.source_url) && (
            <a
              className="text-caption underline"
              href={item.source_url}
              rel="noreferrer"
              target="_blank"
            >
              {t(($) => $.source_url)}
            </a>
          )}
          <TriageItemHistory wsId={wsId} issueId={item.issue.id} />
        </div>
      </details>
    </div>
  ) : null;
  const detailPane = selectedId && (accessLost || isTriageUnavailable(detail.error)) ? (
    <TriageLoadError message={t(($) => $.access_denied)} isFetching={false} />
  ) : selectedId ? (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      {detail.isError && (
        <p role="alert" className="p-4">
          {detail.error.message}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <ErrorBoundary key={selectedId}>
          <IssueDetail
            issueId={selectedId}
            defaultSidebarOpen={false}
            layoutId="triage-issue-detail"
            presentation="triage"
            reviewContext={reviewContext}
            leadingAction={
              compact || view === "history" ? (
                <Button
                  variant="ghost"
                  className={TRIAGE_CONTROL}
                  onClick={() => changeParams({ issue: "" })}
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                  {view === "history" ? t(($) => $.history) : t(($) => $.back)}
                </Button>
              ) : undefined
            }
            onDelete={() => {
              changeParams({ issue: "" });
              focusRow("");
            }}
          />
        </ErrorBoundary>
      </div>
      {item &&
        ((pending && canReview) ||
          item.issue.admission_status === "rejected" ||
          item.issue.admission_status === "duplicate") && (
        <div className={cn("shrink-0 border-t border-surface-border bg-background py-3", PAGE_GUTTER)}>
          {pending && canReview && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 pe-chat-launcher">
              <div className="flex min-w-0 flex-wrap gap-2">
                {(["duplicate", "reject", "snooze"] as const).map((name) => (
                  <Button
                    key={name}
                    variant="outline"
                    className={TRIAGE_CONTROL}
                    onClick={() => setAction(name)}
                  >
                    {t(($) => $[name])}
                  </Button>
                ))}
                {item.snoozed_until && (
                  <Button
                    variant="ghost"
                    className={cn(TRIAGE_CONTROL, "h-auto whitespace-normal")}
                    onClick={() => setAction("unsnooze")}
                  >
                    {t(($) => $.unsnooze)}
                  </Button>
                )}
              </div>
              <div className="ms-auto flex shrink-0 items-center">
                <Button
                  className={cn(TRIAGE_CONTROL, "rounded-e-none")}
                  onClick={() => setAction("accept")}
                >
                  {t(($) => $.accept)}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        className={cn(
                          TRIAGE_CONTROL,
                          "rounded-s-none border-s-primary-foreground/25 px-2 [@media(pointer:coarse)]:min-w-11",
                        )}
                        aria-label={t(($) => $.accept_options)}
                      />
                    }
                  >
                    <ChevronDown className="size-4" aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top">
                    <DropdownMenuItem
                      className={TRIAGE_CONTROL}
                      onClick={() => setAction("accept_and_execute")}
                    >
                      {t(($) => $.accept_and_execute)}
                    </DropdownMenuItem>
                    <DropdownMenuItem className={TRIAGE_CONTROL} onClick={() => openConversion(scope, wsId, item.issue.id)}>{tc(($) => $.conversion.triageEntry)}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          )}
          {(item.issue.admission_status === "rejected" ||
            item.issue.admission_status === "duplicate") && (
            <Button
              variant="outline"
              className={TRIAGE_CONTROL}
              disabled={!canReview}
              onClick={() => setAction("reopen")}
            >
              {t(($) => $.reopen)}
            </Button>
          )}
        </div>
      )}
    </div>
  ) : (
    <div className="flex h-full items-center justify-center p-6 text-body text-muted-foreground">
      {t(($) => $.choose_task)}
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <CollectionPageHeader guide={{ id: "triage" }}
        icon={Inbox}
        title={t(($) => $.title)}
        refreshing={!accessLost && (view === "history" ? history.isRefetching : list.isRefetching)}
        description={t(($) => $.tagline)}
        learnMore={{
          href: paths.docsPage(DOCS_SLUGS.triage),
          label: t(($) => $.learn_more),
        }}
        actions={enabled && !accessLost && !showWelcome ? (
          <>
            <Button
              variant="ghost"
              className={TRIAGE_CONTROL}
              aria-label={t(($) => $.import_csv)}
              onClick={openImport}
            >
              <Upload className="size-4" />
              <span className="hidden sm:inline">{t(($) => $.import_csv)}</span>
              <span className="sr-only sm:hidden">
                {t(($) => $.import_csv)}
              </span>
            </Button>
            <Button
              variant="outline"
              className={TRIAGE_CONTROL}
              aria-label={t(($) => $.create)}
              onClick={openCreate}
            >
              <Plus className="size-4" />
              <span className="hidden sm:inline">{t(($) => $.create)}</span>
              <span className="sr-only sm:hidden">{t(($) => $.create)}</span>
            </Button>
          </>
        ) : undefined}
      />
      {settings.isPending && !settingsFailed ? (
        <PageLoading label={t(($) => $.loading)}>
          <p role="status" className="p-6">
            {t(($) => $.loading)}
          </p>
        </PageLoading>
      ) : settingsFailed && (settings.data === undefined || isTriageUnavailable(settings.error)) ? (
        <TriageLoadError
          message={isTriageUnavailable(settings.error) ? t(($) => $.access_denied) : t(($) => $.settings_load_failed)}
          isFetching={settings.isFetching}
          onRetry={isTriageUnavailable(settings.error) ? undefined : () => void settings.refetch()}
        />
      ) : !supported ? (
        <p className="p-6">{t(($) => $.unsupported)}</p>
      ) : (
        <>
          {settingsFailed && <TriageLoadError message={t(($) => $.settings_refresh_failed)} isFetching={settings.isFetching} onRetry={() => void settings.refetch()} />}
          {!enabled && (
            <div className="space-y-1 border-b border-surface-border px-4 py-3 text-body">
              <p>{t(($) => $.disabled)}</p>
              <AppLink
                className="text-caption underline"
                href={`${paths.settings()}?tab=triage`}
              >
                {t(($) => $.disabled_hint)}
              </AppLink>
            </div>
          )}
          <div
            className={cn("flex shrink-0 items-center gap-1 overflow-x-auto border-b border-surface-border py-1 [&>button]:shrink-0", PAGE_GUTTER)}
            role="tablist"
            aria-label={t(($) => $.title)}
          >
            {VIEWS.map((name) => (
              <Button
                key={name}
                role="tab"
                aria-selected={view === name}
                id={`triage-view-${name}`}
                aria-controls="triage-view-panel"
                tabIndex={view === name ? 0 : -1}
                onKeyDown={(event) => {
                  const index = VIEWS.indexOf(name);
                  const nextIndex =
                    event.key === "ArrowRight"
                      ? (index + 1) % VIEWS.length
                      : event.key === "ArrowLeft"
                        ? (index + VIEWS.length - 1) % VIEWS.length
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? VIEWS.length - 1
                            : -1;
                  if (nextIndex < 0) return;
                  event.preventDefault();
                  selectView(VIEWS[nextIndex]!, true);
                }}
                variant={view === name ? "secondary" : "ghost"}
                className={TRIAGE_CONTROL}
                onClick={() => selectView(name)}
              >
                {t(($) => $[name])}
                {name !== "history" && (
                  <span className="ml-1 text-caption tabular-nums">
                    {name === "all"
                      ? (counts.data?.pending ?? 0)
                      : (counts.data?.[name] ?? 0)}
                  </span>
                )}
              </Button>
            ))}
          </div>
          {view === "history" && !(compact && selectedId) && filterControls}
          <div
            id="triage-view-panel"
            role="tabpanel"
            aria-labelledby={`triage-view-${view}`}
            className="min-h-0 flex-1 border-t border-surface-border"
          >
            {showWelcome ? (
              <TriageWelcome
                docsHref={paths.docsPage(DOCS_SLUGS.triage)}
                onCreate={openCreate}
                onImport={openImport}
              />
            ) : view === "history" && !selectedId ? (
              <div className="flex h-full flex-col">
                {historyFailed && (
                  <TriageLoadError
                    message={historyUnavailable ? t(($) => $.access_denied) : hasHistoryData ? t(($) => $.history_refresh_failed) : t(($) => $.history_load_failed)}
                    isFetching={history.isFetching}
                    onRetry={historyUnavailable ? undefined : () => void history.refetch()}
                  />
                )}
                <div
                  className="min-h-0 flex-1 overflow-y-auto px-4"
                  ref={(node) => {
                    if (node) node.scrollTop = historyScrollRef.current;
                  }}
                  onScroll={(event) => {
                    historyScrollRef.current = event.currentTarget.scrollTop;
                  }}
                >
                  {history.isPending && !historyFailed ? (
                    <PageLoading label={t(($) => $.loading)}>
                      <p role="status" className="p-6">
                        {t(($) => $.loading)}
                      </p>
                    </PageLoading>
                  ) : historyFailed && !hasHistoryData ? null : !history.data?.entries.length ? (
                    <div className="flex min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
                      <h2
                        ref={emptyRef}
                        tabIndex={-1}
                        className="text-body font-medium"
                      >
                        {total > 0
                          ? t(($) => $.history_page_empty)
                          : historyFilters.length > 0
                            ? t(($) => $.history_no_matches)
                            : t(($) => $.history_empty)}
                      </h2>
                      {total > 0 ? (
                        <Button
                          variant="outline"
                          className={TRIAGE_CONTROL}
                          onClick={() => changeParams({ offset: "" })}
                        >
                          {t(($) => $.history_first_page)}
                        </Button>
                      ) : historyFilters.length > 0 ? (
                        <>
                          <p className="text-caption text-muted-foreground">
                            {t(($) => $.history_no_matches_description)}
                          </p>
                          <Button
                            variant="outline"
                            className={TRIAGE_CONTROL}
                            onClick={clearHistoryFilters}
                          >
                            {t(($) => $.clear_filters)}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : (
                    <TriageHistoryTimeline
                      wsId={wsId}
                      entries={history.data.entries}
                      onOpenIssue={(issueId) => changeParams({ issue: issueId })}
                      onOpenImport={(batchId) => setImportOpen({ batchId })}
                    />
                  )}
                </div>
                <Pagination
                  offset={offset}
                  total={total}
                  onChange={(next) => changeParams({ offset: String(next) })}
                />
              </div>
            ) : view === "history" ? (
              detailPane
            ) : compact ? (
              selectedId ? (
                detailPane
              ) : (
                queue
              )
            ) : (
              <ResizablePanelGroup orientation="horizontal">
                <ResizablePanel
                  defaultSize="380px"
                  minSize="320px"
                  maxSize="480px"
                  groupResizeBehavior="preserve-pixel-size"
                  className="border-r border-surface-border"
                >
                  {queue}
                </ResizablePanel>
                <ResizableHandle />
                <ResizablePanel minSize="40%">
                  {detailPane}
                </ResizablePanel>
              </ResizablePanelGroup>
            )}
          </div>
        </>
      )}
      {createOpen && !accessLost && (
        <TriageCreateDialog
          wsId={wsId}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) =>
            changeParams({ issue: created.issue.id, view: "ready" })
          }
        />
      )}
      {action && item && settings.data && (
        <TriageActionDialog
          key={`${wsId}:${item.issue.id}:${action}`}
          wsId={wsId}
          item={item}
          action={action}
          settings={settings.data}
          onClose={() => setAction(null)}
          onSuccess={afterDecision}
        />
      )}
      {batchOpen && !accessLost && (
        <TriageBatchDialog
          wsId={wsId}
          items={rows.filter((row) => selected.has(row.issue.id))}
          onClose={() => setBatchOpen(false)}
          onSuccess={(ids) =>
            setSelected(
              (old) => new Set([...old].filter((id) => !ids.includes(id))),
            )
          }
        />
      )}
      {importSelection && !accessLost && (
        <TriageImportDialog
          wsId={wsId}
          batchId={importSelection.batchId}
          onClose={() => {
            setImportOpen(null);
            changeParams({ batch: "" });
          }}
        />
      )}
    </div>
  );
}

function Pagination({
  offset,
  total,
  onChange,
}: {
  offset: number;
  total: number;
  onChange: (offset: number) => void;
}) {
  const { t } = useT("triage");
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-surface-border ps-3 pe-chat-launcher py-2">
      <span className="text-caption text-muted-foreground">
        {t(($) => $.total, { count: total })}
      </span>
      <div className="flex gap-1">
        <Button
          variant="ghost"
          className={TRIAGE_CONTROL}
          disabled={offset === 0}
          onClick={() => onChange(Math.max(0, offset - 50))}
        >
          {t(($) => $.previous)}
        </Button>
        <Button
          variant="ghost"
          className={TRIAGE_CONTROL}
          disabled={offset + 50 >= total}
          onClick={() => onChange(offset + 50)}
        >
          {t(($) => $.next)}
        </Button>
      </div>
    </div>
  );
}
