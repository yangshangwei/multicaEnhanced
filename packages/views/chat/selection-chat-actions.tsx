"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useChatStore } from "@multica/core/chat";
import { selectionChatSessionOptions } from "@multica/core/chat/selection-queries";
import { chatKeys } from "@multica/core/chat/queries";
import { isSelectionScopeCurrent, selectionSourceAccessOptions, useSelectionActionStore, type SelectionOperation } from "@multica/core/selection-actions";
import { Button } from "@multica/ui/components/ui/button";
import { DialogFooter } from "@multica/ui/components/ui/dialog";
import { SelectionExcerptPreview } from "../selection-actions/excerpt-preview";
import { useT } from "../i18n";
import { ChatInput } from "./components/chat-input";
import { AgentPicker } from "./components/new-chat-button";
import { useChatController } from "./components/use-chat-controller";
import { useSelectionChatDestination } from "./use-selection-chat-destination";

/** Hosted inside the shared action card; no second modal or global new-chat draft. */
export function SelectionChatActions({ operation, onClose, onDiscard, sourceBlocked = false }: {
  operation: SelectionOperation;
  onClose: () => void;
  onDiscard?: () => void;
  sourceBlocked?: boolean;
}) {
  const { t } = useT("selection-actions");
  const { openChat, floating } = useSelectionChatDestination();
  const qc = useQueryClient();
  const c = useChatController({ isActive: false, selectionOperation: operation });
  const sessions = useMemo(() => c.sessions.filter((session) => session.status !== "archived"), [c.sessions]);
  const activeChatSessionId = useChatStore.getState().activeSessionId ?? null;
  const initialTarget = operation.action === "quote"
    ? operation.targetId ?? (activeChatSessionId && sessions.some((session) => session.id === activeChatSessionId) ? activeChatSessionId : "")
    : "";
  const [target, setTarget] = useState(initialTarget);
  const [userSelectedTarget, setUserSelectedTarget] = useState(Boolean(operation.targetId));
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (operation.action !== "quote" || userSelectedTarget || target) return;
    const activeId = useChatStore.getState().activeSessionId;
    if (activeId && sessions.some((session) => session.id === activeId)) {
      setTarget(activeId);
    }
  }, [operation.action, userSelectedTarget, target, sessions]);
  const liveOperation = () => {
    const state = useSelectionActionStore.getState();
    return state.operations?.find((item) => item.id === operation.id)
      ?? (state.operation?.id === operation.id ? state.operation : null);
  };
  const current = () => isSelectionScopeCurrent(operation.scope) && !!liveOperation();
  const openSession = (sessionId: string) => {
    if (!current()) return;
    openChat(sessionId);
    onClose();
  };
  const append = async () => {
    if (sourceBlocked || !target || checking || !current()) return;
    setChecking(true); setFailed(false);
    try {
      if (!await qc.fetchQuery(selectionSourceAccessOptions(operation))) { setFailed(true); return; }
      const session = await qc.fetchQuery(selectionChatSessionOptions(operation.scope, target));
      if (!current()) return;
      if (!session || session.id !== target || session.workspace_id !== operation.scope.workspaceId || session.status === "archived") {
        setFailed(true); return;
      }
      if (!useSelectionActionStore.getState().update(operation.id, operation.scope, { targetId: session.id })) return;
      openSession(session.id);
    } catch { if (current()) setFailed(true); }
    finally { if (current()) setChecking(false); }
  };
  const unknown = operation.status === "unknown";
  const saved = operation.status === "saved";
  const locked = unknown || saved || operation.status === "submitting";

  return <div
    className={operation.action === "ask"
      ? "flex min-h-0 flex-col gap-4 group-data-[maximized=true]/popup:flex-1"
      : "space-y-4"}
    data-selection-action-popup
  >
    <SelectionExcerptPreview excerpt={operation.excerpt} />
    {operation.action === "quote" ? <>
      <label className="flex flex-col gap-2 text-body">
        {t(($) => $.chat.choose_session)}
        <select aria-label={t(($) => $.chat.choose_session)} className="h-10 rounded-md border border-surface-border bg-surface px-3" value={target} disabled={checking || locked}
          onChange={(event) => { setUserSelectedTarget(true); setTarget(event.target.value); setFailed(false); }}>
          <option value="">{t(($) => $.chat.choose_session)}</option>
          {sessions.map((session) => <option key={session.id} value={session.id}>{session.title || session.id}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button className="pointer-coarse:min-h-11" disabled={sourceBlocked || !target || checking || locked || c.sessionsError} onClick={() => void append()}>
          {checking ? t(($) => $.chat.preparing) : t(($) => $.chat.append_draft)}
        </Button>
        {!locked && onDiscard && <Button type="button" variant="ghost" className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" onClick={onDiscard}>{t(($) => $.host.discard_short)}</Button>}
      </div>
      {(failed || c.sessionsError) && <p role="alert" className="text-body text-destructive">{t(($) => $.chat.missing_session)}</p>}
      {saved && <p role="status" className="text-body">{t(($) => $.chat.draft_saved)}</p>}
    </> : <>
      <div className="flex min-h-0 flex-col gap-2.5 group-data-[maximized=true]/popup:flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 basis-60 text-body text-foreground">
            {operation.sessionId || locked ? t(($) => $.chat.question_hint)
              : floating ? t(($) => $.chat.ask_floating_hint) : t(($) => $.chat.ask_page_hint)}
          </p>
          {!operation.sessionId && <AgentPicker agents={c.availableAgents} userId={c.user?.id} currentAgentId={operation.targetId}
            onSelect={(agent) => { if (!locked && current()) useSelectionActionStore.getState().update(operation.id, operation.scope, { targetId: agent.id }); }}
            triggerRender={<Button variant="outline" disabled={locked} className="pointer-coarse:min-h-11" aria-label={c.activeAgent ? `${t(($) => $.chat.choose_agent)}: ${c.activeAgent.name}` : t(($) => $.chat.choose_agent)} />}
            trigger={<>
              <span>{c.activeAgent?.name ?? t(($) => $.chat.choose_agent)}</span>
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </>} />}
        </div>
        <ChatInput embedded draftKeyOverride={operation.draftKey} editorKeyOverride={`selection-chat:${operation.id}`}
          disabled={sourceBlocked || locked || !c.activeAgent || c.isAgentArchived || c.isAgentAccessRevoked || !c.isAgentRuntimeBound}
          noAgent={!c.activeAgent}
          noAgentPlaceholder={!operation.sessionId && c.availableAgents.length > 0 ? t(($) => $.chat.choose_agent_hint) : undefined}
          agentArchived={c.isAgentArchived}
          agentAccessRevoked={c.isAgentAccessRevoked}
          agentRuntimeRequired={!c.isAgentRuntimeBound}
          uploadEnabled={c.uploadEnabled && !locked} agentName={c.activeAgent?.name}
          onSend={async (...args) => {
            if (sourceBlocked || !current()) return false;
            setFailed(false);
            const accepted = await c.handleSend(...args);
            if (!current()) return false;
            if (accepted) {
              const sessionId = liveOperation()?.sessionId;
              if (sessionId) openSession(sessionId);
            } else setFailed(true);
            return accepted;
          }} />
      </div>
      {unknown && <p role="alert" className="text-body">{t(($) => $.chat.result_unknown)}</p>}
      {!unknown && failed && <p role="alert" className="text-body text-destructive">{operation.sessionId ? t(($) => $.chat.session_saved) : t(($) => $.chat.failed)}</p>}
      {saved && <p role="status" className="text-body">{operation.execution === "queued" ? t(($) => $.task.queued) : t(($) => $.task.accepted)}</p>}
      {(operation.sessionId || unknown) && <DialogFooter>
        <Button variant="outline" className="pointer-coarse:min-h-11" onClick={() => {
          if (operation.sessionId) openSession(operation.sessionId);
          else { void qc.invalidateQueries({ queryKey: chatKeys.sessions(operation.scope.workspaceId) }); openChat(); onClose(); }
        }}>{unknown ? t(($) => $.chat.check_result) : t(($) => $.chat.open_chat)}</Button>
      </DialogFooter>}
    </>}
  </div>;
}
