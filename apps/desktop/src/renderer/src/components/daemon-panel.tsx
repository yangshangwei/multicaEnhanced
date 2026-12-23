import { MANAGEMENT_PENDING_LABEL_KEYS } from "../../../shared/daemon-types";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  Copy as CopyIcon,
  ChevronRight,
  RefreshCw,
  Search,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogMaximize,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { toast } from "sonner";
import { useT } from "@multica/views/i18n";
import type { DaemonStatus, DaemonTaskTiming } from "../../../shared/daemon-types";
import {
  DAEMON_STATE_COLORS,
  formatUptime,
} from "../../../shared/daemon-types";
import { parseLogLine, type LogLevel, type ParsedLogLine } from "./parse-daemon-log";

interface DaemonPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: DaemonStatus;
  /** Number of runtimes this local daemon has registered (for the context badge). */
  runtimeCount: number;
}

const MAX_LOG_LINES = 500;
const LEVELS: readonly LogLevel[] = ["DEBUG", "INFO", "WARN", "ERROR"];

const LEVEL_BADGE_CLASS: Record<LogLevel, string> = {
  DEBUG: "border-muted-foreground/25 text-muted-foreground",
  INFO: "border-foreground/15 text-foreground",
  WARN: "border-warning/40 text-warning-foreground",
  ERROR: "border-destructive/40 text-destructive-foreground",
};

// What gets rendered in the viewport — a single line or a folded group of
// consecutive lines that share the same `message`. The group form is what
// turns a wall of `DBG poll: no tasks` into a single placeholder.
type DisplayItem =
  | { kind: "line"; line: ParsedLogLine }
  | { kind: "group"; first: ParsedLogLine; rest: ParsedLogLine[] };

export function DaemonPanel({
  open,
  onOpenChange,
  status,
  runtimeCount,
}: DaemonPanelProps) {
  const { t } = useT("desktop");
  const [logs, setLogs] = useState<ParsedLogLine[]>([]);
  const [search, setSearch] = useState("");
  // Each level chip is an independent toggle. DEBUG is off by default so
  // poll-loop noise doesn't drown out real events when the panel opens —
  // users opt in if they want to see it.
  const [enabledLevels, setEnabledLevels] = useState<Set<LogLevel>>(
    () => new Set<LogLevel>(["INFO", "WARN", "ERROR"]),
  );
  const [autoScroll, setAutoScroll] = useState(true);
  const [expandedFields, setExpandedFields] = useState<Set<number>>(new Set());
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set());
  const [activeTab, setActiveTab] = useState<"logs" | "timings">("logs");
  const [timings, setTimings] = useState<DaemonTaskTiming[]>([]);
  const [timingsLoading, setTimingsLoading] = useState(false);

  const idCounterRef = useRef(0);
  const logContainerRef = useRef<HTMLDivElement>(null);

  const loadTimings = useCallback(async () => {
    const fetcher = window.daemonAPI?.getTimings;
    if (!fetcher) return;
    setTimingsLoading(true);
    try {
      const next = await fetcher();
      setTimings(Array.isArray(next) ? next : []);
    } catch {
      // Keep previous snapshot on transient localhost probe errors.
    } finally {
      setTimingsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || activeTab !== "timings") return;
    void loadTimings();
  }, [open, activeTab, loadTimings]);

  // --- Log stream subscription ---
  // Active only while the modal is open. On open we replay the file's tail
  // (~200 lines) so users have context for "what just happened"; on close
  // we tear down the watcher so the main process isn't doing work for a
  // hidden UI.
  useEffect(() => {
    if (!open) return;
    setLogs([]);
    setExpandedFields(new Set());
    setExpandedGroups(new Set());
    idCounterRef.current = 0;

    window.daemonAPI.startLogStream();
    const unsub = window.daemonAPI.onLogLine((line) => {
      const id = ++idCounterRef.current;
      const parsed = parseLogLine(line, id);
      if (parsed.message === "task timing summary") {
        void loadTimings();
      }
      setLogs((prev) => {
        const next =
          prev.length >= MAX_LOG_LINES
            ? [...prev.slice(prev.length - MAX_LOG_LINES + 1), parsed]
            : [...prev, parsed];
        return next;
      });
    });
    return () => {
      unsub();
      window.daemonAPI.stopLogStream();
    };
  }, [open, loadTimings]);

  // --- Derived: counts per level (for filter chip badges) ---
  const levelCounts = useMemo(() => {
    const counts: Record<LogLevel, number> = {
      DEBUG: 0,
      INFO: 0,
      WARN: 0,
      ERROR: 0,
    };
    for (const l of logs) {
      if (l.level) counts[l.level] += 1;
    }
    return counts;
  }, [logs]);

  // --- Derived: filtered list (level toggle + search) ---
  // Lines that didn't parse (level = null) always pass — they're typically
  // panic stack traces / partial writes; never silently drop them.
  const filtered = useMemo(() => {
    let result = logs;
    result = result.filter((l) => {
      if (!l.level) return true;
      return enabledLevels.has(l.level);
    });
    if (search) {
      const q = search.toLowerCase();
      result = result.filter((l) => l.raw.toLowerCase().includes(q));
    }
    return result;
  }, [logs, enabledLevels, search]);

  // --- Derived: collapse runs of consecutive lines that share the same
  // message into a single group placeholder. The most common case is the
  // 1-min `DBG poll: no tasks` heartbeat that otherwise pushes real events
  // off-screen. Grouping happens AFTER filtering so toggling DEBUG off
  // doesn't strand groups.
  const displayed = useMemo<DisplayItem[]>(() => {
    const out: DisplayItem[] = [];
    for (const line of filtered) {
      const last = out[out.length - 1];
      if (!last) {
        out.push({ kind: "line", line });
        continue;
      }
      const lastMessage =
        last.kind === "line" ? last.line.message : last.first.message;
      if (lastMessage && lastMessage === line.message) {
        if (last.kind === "line") {
          out[out.length - 1] = {
            kind: "group",
            first: last.line,
            rest: [line],
          };
        } else {
          last.rest.push(line);
        }
      } else {
        out.push({ kind: "line", line });
      }
    }
    return out;
  }, [filtered]);

  // --- Auto-scroll: pin to bottom while live; release on user scroll ---
  useEffect(() => {
    if (!autoScroll) return;
    const el = logContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [displayed, autoScroll]);

  const handleScroll = useCallback(() => {
    const el = logContainerRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    // Only flip auto-scroll OFF on user-initiated scroll-up; never flip ON
    // here. Re-enabling lives in the "Jump to latest" footer button so a
    // burst of lines doesn't yank a reading user back to the bottom.
    if (!atBottom && autoScroll) setAutoScroll(false);
  }, [autoScroll]);

  const handleResume = useCallback(() => {
    setAutoScroll(true);
    const el = logContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const handleCopy = useCallback(async () => {
    const text = filtered.map((l) => l.raw).join("\n");
    if (await copyText(text)) {
      toast.success(
        t(($) => $.daemon_logs.copied, { count: filtered.length }),
      );
    } else {
      toast.error(t(($) => $.daemon_logs.copy_failed));
    }
  }, [filtered, t]);

  const handleClear = useCallback(() => {
    setLogs([]);
    setExpandedFields(new Set());
    setExpandedGroups(new Set());
  }, []);

  const toggleLevel = useCallback((lv: LogLevel) => {
    setEnabledLevels((prev) => {
      const next = new Set(prev);
      if (next.has(lv)) next.delete(lv);
      else next.add(lv);
      return next;
    });
  }, []);

  const toggleFields = useCallback((id: number) => {
    setExpandedFields((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleGroup = useCallback((id: number) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const hasActiveFilter = !!search || enabledLevels.size < LEVELS.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        showCloseButton={false}
        showMaximizeButton={false}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Server className="size-4 shrink-0 text-muted-foreground" />
            <DialogTitle className="text-body font-medium">
              {t(($) => $.daemon_logs.title)}
            </DialogTitle>
            <ContextBadge status={status} runtimeCount={runtimeCount} />
            <div
              role="tablist"
              className="ml-1 inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-caption"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "logs"}
                onClick={() => setActiveTab("logs")}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  activeTab === "logs"
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(($) => $.daemon_logs.tabs.logs)}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "timings"}
                onClick={() => setActiveTab("timings")}
                className={cn(
                  "rounded px-2 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  activeTab === "timings"
                    ? "bg-background font-medium text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(($) => $.daemon_logs.tabs.timings)}
              </button>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <DialogMaximize />
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={t(($) => $.daemon_logs.close)}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {activeTab === "timings" ? (
          <TaskTimingsView
            timings={timings}
            loading={timingsLoading}
            onRefresh={() => void loadTimings()}
          />
        ) : (
          <>
        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          {/* Search */}
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t(($) => $.daemon_logs.search)}
              aria-label={t(($) => $.daemon_logs.search)}
              className="h-7 rounded-md bg-background pl-7 pr-2 text-caption md:text-caption"
            />
          </div>

          {/* Level toggle chips. Each chip is independent — click to
              show/hide that level. DEBUG starts hidden because the
              poll-loop heartbeat dominates otherwise. */}
          <div className="flex items-center gap-1">
            {LEVELS.map((lv) => (
              <FilterChip
                key={lv}
                active={enabledLevels.has(lv)}
                onClick={() => toggleLevel(lv)}
                label={lv}
                count={levelCounts[lv]}
                variant={lv}
              />
            ))}
          </div>

          {/* Right-aligned actions */}
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7"
              onClick={handleCopy}
              disabled={filtered.length === 0}
            >
              <CopyIcon className="size-3.5 mr-1.5" />
              {t(($) => $.daemon_logs.copy)}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7"
              onClick={handleClear}
              disabled={logs.length === 0}
            >
              <Trash2 className="size-3.5 mr-1.5" />
              {t(($) => $.daemon_logs.clear)}
            </Button>
          </div>
        </div>

        {/* Logs viewport */}
        <div
          ref={logContainerRef}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto bg-muted/20 px-2 py-1 font-mono text-caption"
        >
          {displayed.length === 0 ? (
            <EmptyState
              hasLogs={logs.length > 0}
              hasFilter={hasActiveFilter}
              isRunning={status.state === "running"}
            />
          ) : (
            <div className="flex flex-col">
              {displayed.map((item) =>
                item.kind === "line" ? (
                  <LogLineRow
                    key={item.line.id}
                    line={item.line}
                    expanded={expandedFields.has(item.line.id)}
                    onToggle={() => toggleFields(item.line.id)}
                    search={search}
                  />
                ) : (
                  <GroupRows
                    key={item.first.id}
                    first={item.first}
                    rest={item.rest}
                    expanded={expandedGroups.has(item.first.id)}
                    onToggle={() => toggleGroup(item.first.id)}
                    expandedFields={expandedFields}
                    onToggleFields={toggleFields}
                    search={search}
                  />
                ),
              )}
            </div>
          )}
        </div>

        {/* Status bar — count only. The "is the user following" state is
            communicated implicitly by the presence of the Jump-to-latest
            button below; an explicit "Paused" word read as "log stream is
            paused" (it isn't — data keeps flowing into the buffer). */}
        <div className="flex shrink-0 items-center justify-between border-t bg-muted/30 px-4 py-1.5 text-caption text-muted-foreground">
          <span className="tabular-nums">
            {t(($) => $.daemon_logs.showing, {
              visible: filtered.length,
              total: logs.length,
            })}
            {logs.length === MAX_LOG_LINES && (
              <span className="ml-1 text-muted-foreground">
                {t(($) => $.daemon_logs.buffer_full)}
              </span>
            )}
          </span>
          {!autoScroll && (
            <button
              type="button"
              onClick={handleResume}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowDown className="size-3" />
              {t(($) => $.daemon_logs.jump_to_latest)}
            </button>
          )}
        </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------- Sub-components ----------

function ContextBadge({
  status,
  runtimeCount,
}: {
  status: DaemonStatus;
  runtimeCount: number;
}) {
  const { t } = useT("desktop");
  const { t: tSettings } = useT("settings");
  const isRunning = status.state === "running";
  const uptime = formatUptime(status.uptime).replace(
    /(\d+(?:\.\d+)?)(h|m|s)\b/g,
    (_, value: string, unit: "h" | "m" | "s") =>
      tSettings(($) => $.desktop.daemon.uptime_units[unit], { value }),
  );
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border bg-background px-1.5 py-0.5 text-caption font-normal">
      <span
        className={cn(
          "size-1.5 rounded-full",
          DAEMON_STATE_COLORS[status.state],
        )}
      />
      <span
        className={cn(
          "tabular-nums",
          isRunning ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {status.managementPendingReason ? tSettings(($) => $.desktop.daemon[MANAGEMENT_PENDING_LABEL_KEYS[status.managementPendingReason ?? "switching"]]) : tSettings(($) => $.desktop.daemon.states[status.state])}
      </span>
      {isRunning && status.uptime && (
        <span className="text-muted-foreground">
          · {uptime}
        </span>
      )}
      {isRunning && runtimeCount > 0 && (
        <span className="text-muted-foreground">
          · {t(($) => $.daemon_logs.runtime_count, { count: runtimeCount })}
        </span>
      )}
    </span>
  );
}

function FilterChip({
  active,
  onClick,
  label,
  count,
  variant,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  variant?: LogLevel;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2 text-caption transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? variant
            ? LEVEL_BADGE_CLASS[variant]
            : "bg-accent text-accent-foreground"
          : "border-dashed text-muted-foreground",
      )}
    >
      {label}
      <span
        className={cn(
          "tabular-nums",
          active ? "text-current" : "text-muted-foreground",
        )}
      >
        {count}
      </span>
    </button>
  );
}

function LevelBadge({ level }: { level: LogLevel }) {
  return (
    <span
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded border px-1 text-micro font-medium uppercase tracking-wide",
        LEVEL_BADGE_CLASS[level],
      )}
    >
      {level}
    </span>
  );
}

function LogLineRow({
  line,
  expanded,
  onToggle,
  search,
}: {
  line: ParsedLogLine;
  expanded: boolean;
  onToggle: () => void;
  search: string;
}) {
  const fieldsId = useId();
  const { t } = useT("desktop");
  const fieldEntries = Object.entries(line.fields);
  const hasFields = fieldEntries.length > 0;

  // Unparseable line — render the raw text so nothing is hidden. Common
  // for panic stack traces and partial writes during log rotation.
  if (!line.timestamp || !line.level) {
    return (
      <div className="break-all whitespace-pre-wrap px-2 py-0.5 text-muted-foreground">
        {highlight(line.raw, search)}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-2 rounded px-2 py-0.5 hover:bg-accent/30">
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {line.timestamp}
      </span>
      <LevelBadge level={line.level} />
      <div className="min-w-0">
        <div className="flex min-w-0 items-baseline gap-2">
          {hasFields ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-controls={fieldsId}
              aria-label={t(($) => $.daemon_logs.fields, { message: line.message })}
              className="inline-flex min-w-0 items-baseline gap-1 rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight aria-hidden className={cn("size-3 shrink-0 self-center", expanded && "rotate-90")} />
              <span className="min-w-0 break-words">{highlight(line.message, search)}</span>
            </button>
          ) : <span className="break-words">{highlight(line.message, search)}</span>}
          {hasFields && !expanded && (
            <span className="min-w-0 truncate text-muted-foreground">
              {fieldEntries
                .map(([k, v]) => `${k}=${truncateValue(v)}`)
                .join("  ")}
            </span>
          )}
        </div>
        {hasFields && (
          <div id={fieldsId} hidden={!expanded} className={cn("ml-1 mt-1 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-muted-foreground", expanded && "grid")}>
            {fieldEntries.map(([k, v]) => (
              <Fragment key={k}>
                <span className="break-all text-muted-foreground">{k}</span>
                <span className="break-all text-foreground">{v}</span>
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function GroupRows({
  first,
  rest,
  expanded,
  onToggle,
  expandedFields,
  onToggleFields,
  search,
}: {
  first: ParsedLogLine;
  rest: ParsedLogLine[];
  expanded: boolean;
  onToggle: () => void;
  expandedFields: Set<number>;
  onToggleFields: (id: number) => void;
  search: string;
}) {
  const { t } = useT("desktop");
  // Folded: show the first occurrence so the user still sees a sample
  // (timestamp, level, message), then a click-to-expand placeholder for
  // the suppressed run. The placeholder uses a dashed border + italics
  // so the eye reads it as "not a real line".
  if (!expanded) {
    return (
      <>
        <LogLineRow
          line={first}
          expanded={expandedFields.has(first.id)}
          onToggle={() => onToggleFields(first.id)}
          search={search}
        />
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={false}
          className="my-0.5 ml-2 inline-flex w-fit items-center gap-2 rounded border border-dashed border-muted-foreground/25 bg-muted/30 px-2 py-0.5 text-micro italic text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>···</span>
          <span>
            {t(($) => $.daemon_logs.expand_group, {
              count: rest.length,
              message: truncateValue(first.message, 48),
            })}
          </span>
        </button>
      </>
    );
  }

  // Unfolded: render every line, then a small "collapse" affordance at
  // the end so the user can put the toothpaste back in the tube.
  return (
    <>
      <LogLineRow
        line={first}
        expanded={expandedFields.has(first.id)}
        onToggle={() => onToggleFields(first.id)}
        search={search}
      />
      {rest.map((l) => (
        <LogLineRow
          key={l.id}
          line={l}
          expanded={expandedFields.has(l.id)}
          onToggle={() => onToggleFields(l.id)}
          search={search}
        />
      ))}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded
        className="my-0.5 ml-2 inline-flex w-fit items-center gap-2 rounded border border-dashed border-muted-foreground/25 px-2 py-0.5 text-micro italic text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>···</span>
        <span>
          {t(($) => $.daemon_logs.collapse_group, { count: rest.length + 1 })}
        </span>
      </button>
    </>
  );
}

function EmptyState({
  hasLogs,
  hasFilter,
  isRunning,
}: {
  hasLogs: boolean;
  hasFilter: boolean;
  isRunning: boolean;
}) {
  const { t } = useT("desktop");
  let title: string;
  let subtitle: string;
  if (hasFilter) {
    title = t(($) => $.daemon_logs.empty.no_matches);
    subtitle = t(($) => $.daemon_logs.empty.filter_hint);
  } else if (!isRunning) {
    title = t(($) => $.daemon_logs.empty.not_running);
    subtitle = t(($) => $.daemon_logs.empty.start_hint);
  } else if (!hasLogs) {
    title = t(($) => $.daemon_logs.empty.waiting);
    subtitle = t(($) => $.daemon_logs.empty.realtime_hint);
  } else {
    title = "";
    subtitle = "";
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-muted-foreground">
      <p className="text-body">{title}</p>
      <p className="text-caption text-muted-foreground">{subtitle}</p>
    </div>
  );
}

function formatTimingMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function medianOf(values: number[]): number {
  const valid = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return -1;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid]! : Math.round((valid[mid - 1]! + valid[mid]!) / 2);
}

function formatTimingClock(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso || "—";
  return parsed.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function TaskTimingsView({
  timings,
  loading,
  onRefresh,
}: {
  timings: DaemonTaskTiming[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const { t } = useT("desktop");

  const stats = useMemo(() => {
    const count = timings.length;
    if (count === 0) {
      return {
        count: 0,
        warmRate: "—",
        fastReuseRate: "—",
        medianTtft: "—",
        medianTotal: "—",
      };
    }
    const warmHits = timings.filter((r) => r.warm_hit).length;
    const fastHits = timings.filter((r) => r.fast_reuse_hit).length;
    return {
      count,
      warmRate: `${Math.round((warmHits / count) * 100)}%`,
      fastReuseRate: `${Math.round((fastHits / count) * 100)}%`,
      medianTtft: formatTimingMs(medianOf(timings.map((r) => r.ttft_ms))),
      medianTotal: formatTimingMs(medianOf(timings.map((r) => r.total_ms))),
    };
  }, [timings]);

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-caption text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3 tabular-nums">
          <span className="font-medium text-foreground">
            {t(($) => $.daemon_logs.timings.count, { count: stats.count })}
          </span>
          {stats.count > 0 && (
            <>
              <span>{t(($) => $.daemon_logs.timings.warm_rate, { rate: stats.warmRate })}</span>
              <span>{t(($) => $.daemon_logs.timings.fast_reuse_rate, { rate: stats.fastReuseRate })}</span>
              <span>{t(($) => $.daemon_logs.timings.median_ttft, { value: stats.medianTtft })}</span>
              <span>{t(($) => $.daemon_logs.timings.median_total, { value: stats.medianTotal })}</span>
            </>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7"
          onClick={onRefresh}
          disabled={loading}
        >
          <RefreshCw className={cn("mr-1.5 size-3.5", loading && "animate-spin")} />
          {t(($) => $.daemon_logs.timings.refresh)}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-muted/20">
        {timings.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-muted-foreground">
            <p className="text-body">{t(($) => $.daemon_logs.timings.empty_title)}</p>
            <p className="text-caption">{t(($) => $.daemon_logs.timings.empty_hint)}</p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left font-mono text-caption tabular-nums">
            <thead className="sticky top-0 border-b bg-muted/60 text-micro text-muted-foreground backdrop-blur-xs">
              <tr>
                <th className="px-3 py-1.5 font-medium">{t(($) => $.daemon_logs.timings.col_time)}</th>
                <th className="px-3 py-1.5 font-medium">{t(($) => $.daemon_logs.timings.col_provider)}</th>
                <th className="px-2 py-1.5 font-medium">{t(($) => $.daemon_logs.timings.col_status)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_claim)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_env)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_spawn)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_ttft)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_run)}</th>
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.daemon_logs.timings.col_total)}</th>
                <th className="px-3 py-1.5 font-medium">{t(($) => $.daemon_logs.timings.col_hits)}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {timings.map((row, idx) => (
                <tr key={`${row.task_id}-${row.finished_at}-${idx}`} className="hover:bg-muted/40">
                  <td className="whitespace-nowrap px-3 py-1.5 text-muted-foreground" title={row.task_id}>
                    {formatTimingClock(row.finished_at)}
                  </td>
                  <td className="max-w-[220px] truncate px-3 py-1.5 text-foreground" title={`${row.provider} ${row.model}`.trim()}>
                    <span>{row.provider || "—"}</span>
                    {row.model && (
                      <span className="ml-1.5 text-muted-foreground">{row.model}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    <span
                      className={cn(
                        "inline-block rounded border px-1 py-px text-micro",
                        row.status === "completed"
                          ? "border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                          : row.status === "cancelled"
                            ? "border-border text-muted-foreground"
                            : "border-destructive/40 text-destructive",
                      )}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-muted-foreground">
                    {formatTimingMs(row.claim_ms)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-muted-foreground">
                    {formatTimingMs(row.execenv_ms)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-muted-foreground">
                    {formatTimingMs(row.spawn_ms)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right font-medium text-foreground">
                    {formatTimingMs(row.ttft_ms)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-muted-foreground">
                    {formatTimingMs(row.run_ms)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right font-medium text-foreground">
                    {formatTimingMs(row.total_ms)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5">
                    <div className="flex items-center gap-1">
                      {row.warm_hit && (
                        <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1 py-px text-micro text-emerald-600 dark:text-emerald-400">
                          {t(($) => $.daemon_logs.timings.badge_warm)}
                        </span>
                      )}
                      {row.fast_reuse_hit && (
                        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1 py-px text-micro text-sky-600 dark:text-sky-400">
                          {t(($) => $.daemon_logs.timings.badge_fast)}
                        </span>
                      )}
                      {row.resume && !row.warm_hit && !row.fast_reuse_hit && (
                        <span className="rounded border border-border px-1 py-px text-micro text-muted-foreground">
                          {t(($) => $.daemon_logs.timings.badge_resume)}
                        </span>
                      )}
                      {!row.warm_hit && !row.fast_reuse_hit && !row.resume && (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ---------- Helpers ----------

function truncateValue(value: string, max = 32): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function highlight(text: string, query: string): ReactNode {
  if (!query) return text;
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-warning/30 px-0.5 text-foreground">
        {text.slice(idx, idx + query.length)}
      </mark>
      {text.slice(idx + query.length)}
    </>
  );
}
