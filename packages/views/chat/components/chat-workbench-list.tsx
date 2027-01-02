"use client";

import { useMemo, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Clock, Loader2, Search } from "lucide-react";
import { useWorkspacePresenceMap } from "@multica/core/agents";
import { useChatStore } from "@multica/core/chat";
import { isChatSessionSnoozed, pendingChatTasksOptions, sortChatSessions } from "@multica/core/chat/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import type { Agent, ChatSession } from "@multica/core/types";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@multica/ui/components/ui/input-group";
import { cn } from "@multica/ui/lib/utils";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { formatChatTime, toPreview } from "../lib/format";

interface ChatWorkbenchListProps {
  sessions: ChatSession[];
  agents: Agent[];
  sessionIds: string[];
  focusedId: string | null;
  onToggle: (session: ChatSession) => void;
  onFocus: (session: ChatSession) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}

export function ChatWorkbenchList({
  sessions, agents, sessionIds, focusedId, onToggle, onFocus, searchRef,
}: ChatWorkbenchListProps) {
  const { t } = useT("chat");
  const wsId = useWorkspaceId();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const { data: pending } = useQuery(pendingChatTasksOptions(wsId));
  const running = new Set(pending?.tasks?.map((task) => task.chat_session_id));
  const presence = useWorkspacePresenceMap(wsId);
  const agentById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const active = useMemo(
    () => sortChatSessions(sessions.filter((s) => s.status === "active" && !isChatSessionSnoozed(s))),
    [sessions],
  );
  const untitled = t(($) => $.window.untitled);
  const matches = term ? active.filter((s) =>
    (s.title?.trim() || untitled).toLowerCase().includes(term) ||
    agentById.get(s.agent_id)?.name.toLowerCase().includes(term),
  ) : active;

  const renderRow = (session: ChatSession) => {
    const selected = sessionIds.includes(session.id);
    const focused = focusedId === session.id;
    const agent = agentById.get(session.agent_id);
    const title = session.title?.trim() || untitled;
    const updatedAt = session.last_message?.created_at ?? session.updated_at;
    const unread = focused ? 0 : (session.unread_count ?? (session.has_unread ? 1 : 0));
    const checkboxLabel = selected
      ? t(($) => $.workbench.remove_session, { title })
      : t(($) => $.workbench.add_session, { title });
    return (
      <div
        key={session.id}
        data-chat-session-row={session.id}
        className={cn(
          "mb-0.5 flex min-w-0 items-center gap-3 rounded-lg border border-transparent pr-2.5",
          focused ? "border-brand/25 bg-brand/10" : selected ? "bg-accent" : "hover:bg-accent/60",
        )}
      >
        <button
          type="button"
          title={title}
          aria-current={focused || undefined}
          className="flex h-14 min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => selected ? onFocus(session) : onToggle(session)}
        >
          {agent ? (
            <ActorAvatar actorType="agent" actorId={agent.id} size="lg" showStatusDot profileLink={false} />
          ) : <span className="size-8 shrink-0" />}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className={cn("flex-1 truncate text-label", focused || unread > 0 ? "font-semibold" : "font-medium")}>
                {title}
              </span>
              <time dateTime={updatedAt} className="shrink-0 text-micro tabular-nums text-muted-foreground">
                {formatChatTime(updatedAt)}
              </time>
            </span>
            <span className="mt-0.5 flex items-center gap-1 text-caption text-muted-foreground">
              {agent && (
                <>
                  <span className="max-w-[40%] shrink-0 truncate">{agent.name}</span>
                  <span aria-hidden>·</span>
                </>
              )}
              <WorkbenchPreview
                session={session}
                running={running.has(session.id)}
                offline={presence.byAgent.get(session.agent_id)?.availability === "offline"}
              />
              {unread > 0 && (
                <span
                  aria-label={t(($) => $.session_history.row_subtitle.new_reply)}
                  className="ml-auto shrink-0 rounded-full bg-brand px-1.5 text-micro font-medium text-brand-foreground"
                >
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </span>
          </span>
        </button>
        <Checkbox
          aria-label={checkboxLabel}
          title={checkboxLabel}
          checked={selected}
          onCheckedChange={() => onToggle(session)}
          className="data-checked:border-brand data-checked:bg-brand data-checked:text-brand-foreground dark:data-checked:bg-brand"
        />
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-2 py-3">
      <div className="px-1">
        <InputGroup className="bg-muted">
          <InputGroupAddon><Search aria-hidden /></InputGroupAddon>
          <InputGroupInput
            type="search"
            ref={searchRef}
            aria-label={t(($) => $.workbench.search)}
            placeholder={t(($) => $.workbench.search)}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="md:text-label"
          />
        </InputGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {matches.length === 0 ? (
          <p role="status" className="px-2 py-3 text-caption text-muted-foreground">
            {term ? t(($) => $.workbench.no_results) : t(($) => $.window.no_previous)}
          </p>
        ) : term ? matches.map(renderRow) : [true, false].map((pinned) => {
          const group = active.filter((s) => !!s.pinned === pinned);
          if (!group.length) return null;
          return (
            <Collapsible key={String(pinned)} defaultOpen className="mb-3">
              <CollapsibleTrigger className="group mb-1 flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRight aria-hidden className="size-3.5 group-data-[panel-open]:rotate-90" />
                {pinned ? t(($) => $.list.pinned) : t(($) => $.workbench.recent)}
                <span className="tabular-nums">{group.length}</span>
              </CollapsibleTrigger>
              <CollapsibleContent>{group.map(renderRow)}</CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
    </div>
  );
}

function WorkbenchPreview({ session, running, offline }: {
  session: ChatSession;
  running: boolean;
  offline: boolean;
}) {
  const { t } = useT("chat");
  const draft = useChatStore((state) => state.inputDrafts[session.id]);
  const hasUploads = useChatStore((state) => !!state.inputDraftAttachments[session.id]?.length);
  const last = session.last_message;
  const hasDraft = !!draft?.trim() || hasUploads;
  if (running || hasDraft) {
    const status = offline ? t(($) => $.list.waiting) : t(($) => $.list.typing);
    const StatusIcon = offline ? Clock : Loader2;
    return (
      <>
        {running && (
          <StatusIcon
            aria-hidden={!hasDraft}
            aria-label={hasDraft ? status : undefined}
            className={cn("size-3 shrink-0", !offline && "text-brand motion-safe:animate-spin")}
          />
        )}
        {hasDraft && <span className="shrink-0 text-warning-foreground">{t(($) => $.workbench.draft)}</span>}
        <span className="truncate">{hasDraft ? draft && toPreview(draft) : status}</span>
      </>
    );
  }
  if (last?.failure_reason) return <span className="truncate text-destructive-foreground">{t(($) => $.list.failed)}</span>;
  if (last?.message_kind === "no_response") return <span className="truncate italic">{t(($) => $.list.no_response_preview)}</span>;
  return (
    <span className="truncate">
      {last?.role === "user" && t(($) => $.list.you_prefix)}
      {last ? toPreview(last.content) : t(($) => $.list.no_messages)}
    </span>
  );
}
