"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQueries, useQuery, type InfiniteData } from "@tanstack/react-query";
import { ArrowLeftRight, CircleAlert, CircleCheck, CircleDashed, LoaderCircle, Maximize2, Minimize2, X } from "lucide-react";
import { toast } from "sonner";
import { agentApprovalListOptions } from "@multica/core/agent-approvals/queries";
import { CHAT_WORKBENCH_LIMIT, useChatStore } from "@multica/core/chat";
import { chatKeys, isChatSessionSnoozed, pendingChatSendOptions, pendingChatTaskOptions } from "@multica/core/chat/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import type { Agent, ChatMessagesPage, ChatPendingTask, ChatSession } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { PopupVisibilityProvider, usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { cn } from "@multica/ui/lib/utils";
import { PageLoading } from "../../common/page-loading";
import { useT } from "../../i18n";
import { PageHeader } from "../../layout/page-header";
import { AppLink } from "../../navigation";
import { formatChatTime } from "../lib/format";
import { panelStatus, type PanelStatus } from "../lib/workbench";
import { ChatConversation } from "./chat-conversation";
import { ChatWorkbenchList } from "./chat-workbench-list";
import { ChatWorkbenchEmpty, ChatWorkbenchToolbar } from "./chat-workbench-toolbar";
import { useNewChatShortcut } from "./use-new-chat-shortcut";
import { useChatController, type ChatController } from "./use-chat-controller";

type WorkbenchProps = {
  controller: ChatController;
  newChatButton: ReactNode;
  feedback: ReactNode;
  onBack: (session?: ChatSession) => void;
  onStart: (agent: Agent | null) => void;
  onSnooze: (session: ChatSession, anchor?: HTMLElement) => void;
};

const statusStyle = {
  waiting: "text-warning-foreground bg-warning/10",
  running: "text-brand bg-brand/10",
  done: "text-success-foreground bg-success/10",
  failed: "text-destructive-foreground bg-destructive/10",
  idle: "text-muted-foreground bg-muted",
};
const statusIcon = { waiting: CircleAlert, running: LoaderCircle, done: CircleCheck, failed: CircleAlert, idle: CircleDashed };

// Observe the same caches as the mounted conversations. A task can finish after
// requesting review, so match approvals to its exact turn, never just the agent.
function usePanelStatuses(wsId: string, sessions: ChatSession[]) {
  const { data: approvals } = useQuery({
    ...agentApprovalListOptions(wsId, "pending"),
    enabled: !!wsId && sessions.length > 0,
  });
  const tasks = useQueries({ queries: sessions.map(({ id }) => ({
    ...pendingChatTaskOptions(id, wsId), enabled: false, select: (task: ChatPendingTask) => task.task_id,
  })) });
  const sends = useQueries({ queries: sessions.map(({ id }) => pendingChatSendOptions(wsId, id)) });
  const latest = useQueries({ queries: sessions.map(({ id }) => ({
    queryKey: chatKeys.messagesPage(id),
    enabled: false,
    select: (data: InfiniteData<ChatMessagesPage>) => data.pages[0]?.messages.at(-1),
  })) });
  return sessions.map((session, index) => {
    const pendingId = tasks[index]?.data;
    const last = latest[index]?.data;
    const taskId = pendingId ?? last?.task_id;
    const waiting = !!taskId && !!approvals?.some((approval) =>
      approval.status === "pending" && approval.task_id === taskId && approval.agent_id === session.agent_id,
    );
    return panelStatus(last ?? session.last_message, !!pendingId || !!sends[index]?.data, waiting);
  });
}

export function ChatWorkbench({
  controller: c, newChatButton, feedback, onStart, onBack, onSnooze,
}: WorkbenchProps) {
  const { t } = useT("chat");
  const viewer = c.user?.id ?? "";
  const [prefs, setPrefs] = useState(() => useChatStore.getState().getWorkbench(c.wsId, viewer));
  const [listOpen, setListOpen] = useState(prefs.layout === "parallel" || !prefs.sessionIds.length);
  const [focused, setFocused] = useState<string | null>(null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const [filter, setFilter] = useState<PanelStatus | "all">("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const panels = useRef(new Map<string, HTMLElement>());
  const { layout } = prefs;
  const available = c.sessions.filter((s) => s.status === "active" && !isChatSessionSnoozed(s));
  const selected = prefs.sessionIds.flatMap((id) => available.find((s) => s.id === id) ?? []);
  const ids = selected.map((s) => s.id);
  const statuses = usePanelStatuses(c.wsId, selected);
  const zoom = maximized && ids.includes(maximized) ? maximized : null;
  const visible = selected.filter((s, i) =>
    zoom ? s.id === zoom : filter === "all" || statuses[i] === filter,
  );
  const focus = visible.find((s) => s.id === focused) ?? visible[0];
  useNewChatShortcut(c.availableAgents.find((a) => a.id === focus?.agent_id) ?? null, onStart);
  const count = visible.length;
  const showList = listOpen || selected.length === 0;
  const split = layout === "focus" && count > 1;
  const columns = layout === "parallel" ? prefs.columns || (count === 4 ? 2 : 3) : 2;

  // A transient empty response while fetching must not erase the saved layout.
  useEffect(() => {
    if (!c.sessionsHaveData || c.sessionsError || c.sessionsFetching) return;
    const valid = prefs.sessionIds.filter((id) => c.sessions.some((s) =>
      s.id === id && s.status === "active" && !isChatSessionSnoozed(s),
    ));
    if (valid.length !== prefs.sessionIds.length) {
      setPrefs({ ...prefs, sessionIds: valid });
    }
  }, [c.sessions, c.sessionsError, c.sessionsFetching, c.sessionsHaveData, prefs]);

  useEffect(() => {
    useChatStore.getState().setWorkbench(c.wsId, viewer, prefs);
  }, [c.wsId, viewer, prefs]);

  function choose() {
    setListOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  }

  function reveal(session: ChatSession) {
    setFocused(session.id);
    setFilter("all");
    setMaximized(null);
    requestAnimationFrame(() => {
      const panel = panels.current.get(session.id);
      panel?.scrollIntoView({ block: "nearest", inline: "nearest" });
      panel?.focus({ preventScroll: true });
    });
  }

  function toggle(session: ChatSession) {
    if (ids.includes(session.id)) {
      const sessionIds = ids.filter((id) => id !== session.id);
      setPrefs({ ...prefs, sessionIds });
      if (session.id === zoom) setMaximized(null);
      if (session.id === focused) setFocused(null);
      if (!sessionIds.length) setFilter("all");
      return;
    }
    if (ids.length >= CHAT_WORKBENCH_LIMIT) {
      toast.info(t(($) => $.workbench.limit, { count: CHAT_WORKBENCH_LIMIT }));
      return;
    }
    setPrefs({ ...prefs, sessionIds: [...ids, session.id] });
    reveal(session);
  }

  function promote(session: ChatSession) {
    const index = ids.indexOf(session.id);
    const primary = ids[0];
    if (index < 1 || !primary) return;
    const sessionIds = [...ids];
    sessionIds[index] = primary;
    sessionIds[0] = session.id;
    setPrefs({ ...prefs, sessionIds });
    reveal(session);
  }

  // Keep panels keyed under one grid when promoting, filtering or zooming.
  // Moving a composer between different parent trees drops its live editor.
  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-chat-workbench={layout}>
      <aside className={cn("w-64 shrink-0 flex-col border-r xl:w-[268px]", showList ? "flex" : "hidden")}>
        <PageHeader>
          <span className="min-w-0 flex-1 truncate text-body font-semibold">{t(($) => $.page.title)}</span>
          <span className="shrink-0 text-caption text-muted-foreground">
            {t(($) => $.workbench.selected, { count: selected.length })}
          </span>
          {newChatButton}
        </PageHeader>
        {feedback}
        <ChatWorkbenchList
          sessions={c.sessions} agents={c.agents} sessionIds={ids} focusedId={focus?.id ?? null}
          searchRef={searchRef} onFocus={reveal} onToggle={toggle}
        />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col @container/panels">
        <ChatWorkbenchToolbar
          preferences={prefs}
          showList={showList}
          maximized={!!zoom}
          onToggleList={() => setListOpen(!showList)}
          onChoose={choose}
          onLayout={(next) => {
            if (next === layout) return;
            setFilter("all");
            setListOpen(next === "parallel");
            setPrefs({ ...prefs, layout: next });
          }}
          onSettings={(patch) => setPrefs({ ...prefs, ...patch })}
          onRestore={() => setMaximized(null)}
          onBack={() => onBack(focus)}
        />
        {!showList && feedback}
        {!zoom && layout === "overview" && selected.length > 0 && (
          <div role="group" aria-label={t(($) => $.workbench.status)} className="flex flex-wrap gap-1 px-3 pt-3">
            {(["all", "waiting", "running", "done", "failed", "idle"] as const).map((key) => {
              const total = key === "all" ? selected.length : statuses.filter((status) => status === key).length;
              if (!total && filter !== key && (key === "failed" || key === "idle")) return null;
              const Icon = key !== "all" ? statusIcon[key] : null;
              return (
                <Button key={key} variant={key === filter ? "secondary" : "ghost"} size="sm"
                  aria-pressed={key === filter} onClick={() => setFilter(key)}>
                  {Icon && key !== "all" && <Icon className={cn(statusStyle[key], "rounded-full")} />}
                  {t(($) => $.workbench[key])} <span className="text-caption tabular-nums">{total}</span>
                </Button>
              );
            })}
          </div>
        )}
        {!selected.length ? (
          !c.sessionsHaveData ? (c.sessionsLoading && <PageLoading />) : (
            <ChatWorkbenchEmpty onChoose={choose} hasChats={!!available.length} />
          )
        ) : (
          <div
            className={cn(
              "grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-auto p-2.5",
              count > 1 && columns > 1 && "@min-[630px]/panels:grid-cols-2",
              count > 2 && columns === 3 && "@min-[928px]/panels:grid-cols-3",
              split && "@min-[630px]/panels:grid-cols-[minmax(0,1.65fr)_minmax(305px,1fr)]",
            )}
            style={{ gridAutoRows: split && count > 2 ? "max(310px, calc((100% - 10px) / 2))" : "minmax(310px, 1fr)" }}
          >
            {!count && (
              <div className="flex flex-col items-center justify-center gap-3 text-body text-muted-foreground">
                {t(($) => $.workbench.no_matches)}
                <Button size="sm" variant="outline" onClick={() => setFilter("all")}>{t(($) => $.workbench.show_all)}</Button>
              </div>
            )}
            {selected.map((session, index) => {
              const primary = split && index === 0;
              const shown = visible.includes(session);
              const active = focus?.id === session.id;
              return (
                <article
                  key={session.id}
                  ref={(el) => { if (el) panels.current.set(session.id, el); else panels.current.delete(session.id); }}
                  aria-label={session.title || t(($) => $.window.untitled)}
                  data-workbench-panel={session.id}
                  data-focused={active}
                  tabIndex={-1}
                  hidden={!shown}
                  inert={!shown}
                  onPointerDownCapture={() => setFocused(session.id)}
                  onFocusCapture={() => setFocused(session.id)}
                  className={cn(
                    "min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-surface shadow-xs outline-none",
                    shown ? "flex" : "hidden",
                    active ? "border-brand/60 ring-2 ring-brand/10" : "border-surface-border",
                    primary && count > 2 && "@min-[630px]/panels:sticky @min-[630px]/panels:top-0 @min-[630px]/panels:row-span-2",
                    split && !primary && "@min-[630px]/panels:col-start-2",
                  )}
                  style={{ "--text-body": `${prefs.fontSize}px`, "--text-body--line-height": `${prefs.fontSize + 6}px` } as CSSProperties}
                >
                  <PopupVisibilityProvider visible={shown}>
                    <ChatWorkbenchPanel
                      session={session}
                      active={active}
                      status={statuses[index] ?? "idle"}
                      compact={count > 1 && (layout === "overview" || (split && !primary))}
                      primary={primary}
                      maximized={zoom === session.id}
                      onPromote={split && !primary ? () => promote(session) : undefined}
                      onZoom={() => setMaximized(zoom ? null : session.id)}
                      onRemove={() => toggle(session)}
                      onSnooze={onSnooze}
                      onStart={onStart}
                    />
                  </PopupVisibilityProvider>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function ChatWorkbenchPanel({
  session, active, compact, primary, maximized, status, onPromote, onZoom, onRemove, onStart, onSnooze,
}: Pick<WorkbenchProps, "onStart" | "onSnooze"> & {
  session: ChatSession;
  active: boolean;
  compact: boolean;
  primary: boolean;
  maximized: boolean;
  status: PanelStatus;
  onPromote?: () => void;
  onZoom: () => void;
  onRemove: () => void;
}) {
  const { t } = useT("chat");
  const visible = usePopupVisibility();
  const c = useChatController({ panelSessionId: session.id, isActive: active && visible });
  const paths = useWorkspacePaths();
  const zoomLabel = maximized ? t(($) => $.workbench.restore) : t(($) => $.workbench.maximize);
  const Icon = statusIcon[status];
  const badge = (
    <span className={cn("flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-micro font-medium", statusStyle[status])}>
      <Icon className={cn("size-3", status === "running" && "motion-safe:animate-spin")} />
      {t(($) => $.workbench[status])}
    </span>
  );

  return (
    <ChatConversation
      controller={c}
      panel={{ sessionId: session.id, focused: active && visible, visible, compact }}
      header={{
        status: status === "waiting" ? <AppLink href={paths.agentApprovals()}>{badge}</AppLink> : badge,
        subtitle: (
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            {primary && <span className="shrink-0 text-brand">{t(($) => $.workbench.primary)}</span>}
            <span className="truncate">{c.activeAgent?.name}</span>
            {compact && <time className="hidden shrink-0 tabular-nums @min-[400px]:inline">{formatChatTime(session.last_message?.created_at ?? session.updated_at)}</time>}
          </div>
        ),
        controls: (
          <>
            {onPromote && (
              <Button size="xs" variant="secondary" title={t(($) => $.workbench.promote)} aria-label={t(($) => $.workbench.promote)} onClick={onPromote}>
                <ArrowLeftRight /><span className="hidden @min-[450px]:inline">{t(($) => $.workbench.promote)}</span>
              </Button>
            )}
            <Button size="icon-sm" variant="ghost" aria-label={zoomLabel} title={zoomLabel} onClick={onZoom}>
              {maximized ? <Minimize2 /> : <Maximize2 />}
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t(($) => $.workbench.remove)} title={t(($) => $.workbench.remove)} onClick={onRemove}>
              <X />
            </Button>
          </>
        ),
      }}
      onArchive={(target) => c.archiveSession(target.id)}
      onSnooze={onSnooze}
      onProjectChange={(projectId) => {
        if (projectId === c.activeProjectId) return;
        if (!projectId) {
          c.handleProjectChange(null);
        } else if (c.activeAgent) {
          // A project switch always creates a separate chat with the original agent.
          onStart(c.activeAgent);
          useChatStore.getState().setSelectedProjectId(projectId);
        }
      }}
    />
  );
}
