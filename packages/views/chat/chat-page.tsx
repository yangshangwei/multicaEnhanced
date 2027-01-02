"use client";

import { PageLoading } from "../common/page-loading";
import { PageGuideEntry, PageGuideHost, usePageGuideController } from "../help/page-guide-entry";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { ArrowLeft, LayoutGrid, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@multica/ui/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@multica/ui/components/ui/resizable";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { useWorkspacePaths } from "@multica/core/paths";
import { useChatStore } from "@multica/core/chat";
import {
  useSnoozeChatSession,
  useUnsnoozeChatSession,
} from "@multica/core/chat/mutations";
import { InboxSnoozePicker, type SnoozePickerTarget } from "../inbox/components/inbox-snooze-picker";
import { formatInboxReminderTime } from "../inbox/components/inbox-reminder-time";
import type { Agent, ChatSession } from "@multica/core/types";
import { PageHeader } from "../layout/page-header";
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { ChatThreadList } from "./components/chat-thread-list";
import { ChatQueryFeedback } from "./components/chat-query-feedback";
import { ChatConversation } from "./components/chat-conversation";
import { ChatWorkbench } from "./components/chat-workbench";
import { isChatWorkbench } from "./lib/workbench";
import { ChatWelcome } from "./components/chat-welcome";
import { NewChatButton } from "./components/new-chat-button";
import { useNewChatShortcut } from "./components/use-new-chat-shortcut";
import { useChatController } from "./components/use-chat-controller";

/**
 * Chat tab — the first-class two-pane surface (thread list on the left,
 * conversation on the right), mirroring the Inbox page layout. Shares all
 * conversation logic with the floating FAB via `useChatController`; the
 * left rail reuses `ChatThreadList`.
 *
 * Selection is URL-addressable via `?session=<id>` so a thread can be
 * deep-linked, opened from a notification, and survive refresh. The chat
 * store's `activeSessionId` stays the source of truth (both surfaces read
 * it); the URL is kept in sync in both directions. `?agent=<id>` is the
 * complementary one-shot deep link for a NEW chat: it starts a fresh compose
 * bound to that agent and is then stripped from the URL.
 *
 * Starting a chat is where the agent is chosen: the header ⊕ opens an agent
 * picker (see NewChatButton), so the compose box no longer needs its own
 * agent selector. Unlike the FAB, this page passes no `contextItems` to
 * `ChatInput`, so its `@` mentions fall back to manual search (issue-comment
 * style).
 */
export function ChatPage() {
  const pageGuide = usePageGuideController();
  const { t, i18n } = useT("chat");
  const { searchParams, replace } = useNavigation();
  const wsPaths = useWorkspacePaths();
  const isCompact = useIsCompact();

  const workbench = !isCompact && isChatWorkbench(searchParams);
  const c = useChatController({ isActive: !workbench });
  const snoozeSession = useSnoozeChatSession();
  const unsnoozeSession = useUnsnoozeChatSession();
  const [snoozeTarget, setSnoozeTarget] = useState<(SnoozePickerTarget & { session: ChatSession }) | null>(null);
  const urlSession = searchParams.get("session") || null;
  const urlAgent = searchParams.get("agent") || null;

  // "Composing a brand-new chat" — the user hit ⊕ but hasn't sent yet, so no
  // session exists. At compact widths this decides list-vs-conversation; on desktop the
  // conversation pane is always mounted so it only needs to reset itself once a
  // real session takes over.
  const [composingNew, setComposingNew] = useState(false);
  useEffect(() => {
    // Read the LIVE store value for the same reason as the session sync
    // effects below: under StrictMode's double-invoke this effect replays
    // with the render-captured snapshot, and a stale non-null session (a
    // persisted chat the URL→store effect already cleared) would revert the
    // composingNew=true that the later `?agent=` intent effect just set.
    if (useChatStore.getState().activeSessionId) setComposingNew(false);
  }, [c.activeSessionId]);

  // Two-way sync between the URL (`?session=`) and the chat store's
  // activeSessionId. Both effects read the LIVE store value via
  // `useChatStore.getState()` rather than the render-captured `c.activeSessionId`.
  // That is what keeps them from fighting on mount: a naive mirror effect fires
  // with the stale (null) snapshot and "corrects" the URL by stripping the
  // session before the URL→store effect has applied — breaking deep links and
  // making selection / new-chat feel unresponsive. Reading getState() sees the
  // value the sibling effect just wrote, so the reconciliation converges in one
  // pass and is idempotent under StrictMode's double-invoke.

  // URL → store: deep link, refresh, notification click, back/forward.
  // A linked session is written through even when the store already holds it:
  // the store's first read can precede the workspace slug, so an in-memory
  // match does not prove the workspace-scoped slot has it, and the workspace
  // rehydration would otherwise reset the thread from that empty slot.
  useEffect(() => {
    if (workbench) return;
    if (urlSession || urlSession !== useChatStore.getState().activeSessionId) {
      c.setActiveSession(urlSession);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to URL only
  }, [urlSession, workbench]);

  // store → URL: thread selection, "new chat", and sessions created by sending.
  useEffect(() => {
    if (workbench) return;
    const live = useChatStore.getState().activeSessionId;
    const current = searchParams.get("session") || null;
    if (live !== current) {
      const base = wsPaths.chat();
      replace(live ? `${base}?session=${live}` : base);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to store only
  }, [c.activeSessionId]);

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_chat_layout",
  });

  // `?agent=` intent bookkeeping. The ref holds the param value already
  // consumed (or superseded) so the effect below fires at most once per deep
  // link — it also bridges the async window between replace() and the
  // searchParams actually dropping the param. Any explicit user action must
  // supersede a still-pending intent: agent/member queries can resolve late,
  // and a deferred intent firing after the user picked a thread (or started
  // another chat) would clobber that choice.
  const consumedAgentIntent = useRef<string | null>(null);
  const supersedeAgentIntent = () => {
    if (urlAgent) consumedAgentIntent.current = urlAgent;
  };

  const handleSelect = (session: ChatSession) => {
    supersedeAgentIntent();
    c.handleSelectSession(session);
    setComposingNew(false);
  };

  // Single archive path for both entry points (thread-list row + conversation
  // header). When the archived chat is the one in view, move the pane off it:
  // on desktop advance to the next chat (Inbox-style); when compact drop back to
  // the list, which reads more naturally than being thrown into an unrelated
  // conversation full-screen. Archiving any other chat leaves the view put.
  const handleArchive = (session: ChatSession) => {
    supersedeAgentIntent();
    if (session.id === c.activeSessionId) {
      if (isCompact) {
        c.setActiveSession(null);
        setComposingNew(false);
      } else {
        c.advanceSelectionAfterArchive(session);
      }
    }
    c.archiveSession(session.id);
  };

  const handleOpenSnooze = (session: ChatSession, anchor?: HTMLElement) => {
    if (session.status === "archived" || snoozeSession.isPending) return;
    const rowEl = document.querySelector<HTMLElement>(`[data-chat-session-row="${session.id}"]`);
    setSnoozeTarget({
      key: session.id,
      snoozedUntil: session.snoozed_until,
      snoozeNote: session.snooze_note,
      anchor: anchor ?? rowEl ?? null,
      session,
    });
  };

  const handleSaveSnooze = async (until: string, note?: string) => {
    if (!snoozeTarget) return;
    const { session } = snoozeTarget;
    const updated = await snoozeSession.mutateAsync({
      sessionId: session.id,
      snoozedUntil: until,
      note,
    });
    setSnoozeTarget(null);
    if (!workbench && session.id === c.activeSessionId) {
      if (isCompact) {
        c.setActiveSession(null);
        setComposingNew(false);
      } else {
        c.advanceSelectionAfterArchive(session);
      }
    }
    const timeText = updated.snoozed_until
      ? formatInboxReminderTime(updated.snoozed_until, i18n?.language ?? "en")
      : formatInboxReminderTime(until, i18n?.language ?? "en");
    toast.success(t(($) => $.snooze.saved, { time: timeText }));
  };

  const handleUnsnooze = (session: ChatSession) => {
    unsnoozeSession.mutate(session.id, {
      onSuccess: () => toast.success(t(($) => $.snooze.restored)),
      onError: () => toast.error(t(($) => $.snooze.remind_failed)),
    });
  };

  const startNewChat = (agent: Agent | null) => {
    // A manual ⊕ pick outranks a pending deep link; when called FROM the
    // intent effect the ref is already set to this param, so this is a no-op.
    supersedeAgentIntent();
    if (agent) c.handleStartNewChat(agent);
    else c.handleNewChat();
    setComposingNew(true);
    if (workbench) replace(wsPaths.chat());
  };

  const changeProjectContext = (projectId: string | null) => {
    if (projectId === c.activeProjectId) return;
    c.handleProjectChange(projectId);
    // Removing a project stays in the current conversation. Choosing a
    // project for an existing conversation starts a clean session, and a
    // compact layout must stay in the compose pane after activeSessionId is
    // cleared.
    if (!c.currentSession || projectId !== null) setComposingNew(true);
  };

  // URL → new chat: `?agent=<id>` is the deep link used by "DM" entry points
  // (e.g. the agent detail page) to land on a fresh compose bound to that
  // agent. The permission-filtered agent list loads async, so the intent is
  // consumed on the render where the agent resolves, then the param is
  // stripped so refresh / the session sync above don't replay it. The ref
  // resets once the param is gone so a later identical deep link fires again.
  // A settled miss (access revoked, agent archived, bad id) is a denial: it
  // explains itself with a toast and consumes the intent so a later refetch
  // that surfaces the agent cannot start a chat without a fresh click. While
  // the queries are still loading the intent simply stays pending.
  useEffect(() => {
    if (!urlAgent) {
      consumedAgentIntent.current = null;
      return;
    }
    if (consumedAgentIntent.current === urlAgent) return;
    const agent = c.availableAgents.find((a) => a.id === urlAgent);
    if (agent) {
      consumedAgentIntent.current = urlAgent;
      startNewChat(agent);
      replace(wsPaths.chat());
      return;
    }
    if (c.agentsSettled) {
      consumedAgentIntent.current = urlAgent;
      toast.error(t(($) => $.page.agent_link_no_access));
      replace(wsPaths.chat());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consume when the URL param or the resolving agent list changes
  }, [urlAgent, c.availableAgents, c.agentsSettled]);

  useNewChatShortcut(isCompact || workbench ? null : c.activeAgent, startNewChat);

  const newChatButton = (
    <NewChatButton
      agents={c.availableAgents}
      userId={c.user?.id}
      onStart={startNewChat}
      side="bottom"
    />
  );

  const withPageGuide = (content: ReactNode) => <>
    <PageGuideHost context={{ id: "chat" }} controller={pageGuide} />
    {content}
    <InboxSnoozePicker
      target={snoozeTarget}
      busy={snoozeSession.isPending}
      hint={t(($) => $.snooze.hint)}
      onClose={() => setSnoozeTarget(null)}
      onSave={handleSaveSnooze}
      onRefresh={async () => { await c.refetchSessions(); }}
    />
  </>;

  const refreshingSessions = c.sessionsHaveData && c.sessionsFetching;
  const refreshingMessages = c.messagesHaveData && c.messagesFetching && !c.isFetchingOlderMessages;
  const listHeader = (
    <PageHeader className="@container/chat-list">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <h1 className="truncate text-body font-semibold">{t(($) => $.page.title)}</h1>
        {(refreshingSessions || refreshingMessages) && <PageLoading compact />}
        <PageGuideEntry context={{ id: "chat" }} controller={pageGuide} compactMode="container" />
      </div>
      {!isCompact && (
        <Button
          size="sm"
          variant="brandSubtle"
          onClick={() => replace(`${wsPaths.chat()}?workbench=1`)}
          title={t(($) => $.workbench.title)}
          aria-label={t(($) => $.workbench.title)}
        >
          <LayoutGrid />
          <span className="hidden @min-[274px]/chat-list:inline">{t(($) => $.workbench.entry)}</span>
        </Button>
      )}
      {newChatButton}
    </PageHeader>
  );

  const sessionFeedback = (
    <ChatQueryFeedback
      kind="sessions"
      loading={c.sessionsLoading}
      failed={c.sessionsError}
      hasData={c.sessionsHaveData}
      retrying={c.sessionsFetching}
      onRetry={() => void c.refetchSessions()}
    />
  );
  const listBody = (
    <div className="px-2 py-1">
      {c.sessionsLoading && !c.sessionsError ? (
        <PageLoading className="min-h-64" label={t(($) => $.recovery.loading_sessions)}>
          {sessionFeedback}
        </PageLoading>
      ) : sessionFeedback}
      {(c.sessions.length > 0 || (!c.sessionsLoading && !c.sessionsError)) && <ChatThreadList
        sessions={c.sessions}
        agents={c.agents}
        activeSessionId={c.activeSessionId}
        onSelectSession={handleSelect}
        onArchive={handleArchive}
        onSnooze={handleOpenSnooze}
        onUnsnooze={handleUnsnooze}
      />}
    </div>
  );

  if (workbench) {
    return withPageGuide(
      <ChatWorkbench
        key={JSON.stringify([c.wsId, c.user?.id])}
        controller={c}
        newChatButton={newChatButton}
        feedback={sessionFeedback}
        onStart={startNewChat}
        onBack={(session) => {
          const id = session?.id ?? c.activeSessionId;
          replace(id ? wsPaths.chatSession(id) : wsPaths.chat());
        }}
        onSnooze={handleOpenSnooze}
      />,
    );
  }

  const conversation = (
    <ChatConversation
      controller={c}
      onArchive={handleArchive}
      onSnooze={handleOpenSnooze}
      onUnsnooze={handleUnsnooze}
      onStart={startNewChat}
      onProjectChange={changeProjectContext}
    />
  );

  // Only confirmed empty history gets the welcome. Keep pending deep links,
  // recovery, and already-open conversations on their existing surfaces.
  const showWelcome = c.sessionsHaveData && !c.sessionsLoading && !c.sessionsError
    && c.sessions.length === 0 && !c.activeSessionId && !composingNew
    && !urlSession && !urlAgent;
  if (showWelcome) {
    return withPageGuide(
      <div className="flex min-h-0 flex-1 flex-col">
        {listHeader}
        <ChatWelcome action={
          <NewChatButton
            agents={c.availableAgents}
            userId={c.user?.id}
            onStart={startNewChat}
            label={t(($) => $.welcome.start)}
          />
        } />
      </div>
    );
  }

  // -- Compact: list / conversation toggle -----------------------------------
  if (isCompact) {
    if (c.activeSessionId || composingNew) {
      return withPageGuide(
        <div className="flex flex-1 flex-col min-h-0">
          <div className="flex h-12 shrink-0 items-center border-b px-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                c.setActiveSession(null);
                setComposingNew(false);
              }}
              className="gap-1.5 text-muted-foreground"
            >
              <ArrowLeft className="h-4 w-4" />
              {t(($) => $.page.title)}
            </Button>
            <PageGuideEntry context={{ id: "chat" }} controller={pageGuide} />
          </div>
          {conversation}
        </div>
      );
    }
    return withPageGuide(
      <div className="flex flex-1 flex-col min-h-0">
        {listHeader}
        <div className="flex-1 min-h-0 overflow-y-auto">{listBody}</div>
      </div>
    );
  }

  // Desktop: allow direct composing when the workspace already has threads and
  // an active agent is available (without overriding a pending/denied `?agent=`
  // deep link), avoiding a dead-end "Pick a conversation" screen on entry.
  const hasTarget =
    !!c.activeSessionId ||
    composingNew ||
    (c.sessions.length > 0 && !urlAgent && !!c.activeAgent);
  return withPageGuide(
    <ResizablePanelGroup
      orientation="horizontal"
      className="flex-1 min-h-0"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
    >
      <ResizablePanel
        id="list"
        defaultSize={320}
        minSize={240}
        maxSize={480}
        groupResizeBehavior="preserve-pixel-size"
      >
        <div className="flex flex-col border-r h-full">
          {listHeader}
          <div className="flex-1 min-h-0 overflow-y-auto">{listBody}</div>
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="detail" minSize="40%">
        <div className="flex flex-col min-h-0 h-full">
          {hasTarget ? (
            conversation
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
              <MessageSquare className="h-10 w-10 text-faint-foreground" />
              <p className="text-body">{t(($) => $.page.select_prompt)}</p>
            </div>
          )}
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
