"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, ScrollText } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@multica/ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { ApiError, api } from "@multica/core/api";
import {
  chatKeys,
  contiguousTaskMessageSinceSeq,
  isTaskMessageTaskId,
  mergeTaskMessagesBySeq,
  taskMessagesOptions,
} from "@multica/core/chat/queries";
import type { AgentTask } from "@multica/core/types/agent";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import { useT } from "../../i18n";
import { Button } from "@multica/ui/components/ui/button";
import { AgentTranscriptDialog } from "./agent-transcript-dialog";
import { buildTimeline, type TimelineItem } from "./build-timeline";

interface TranscriptButtonProps {
  task: AgentTask;
  agentName: string;
  /**
   * Pre-loaded timeline. When provided the button skips the fetch and opens
   * the dialog immediately — used by surfaces that already own an accumulating
   * timeline. Omit for terminal tasks; the button will fetch via
   * `api.listTaskMessages` on the first click and cache the result. Omit for
   * live tasks too: the button then subscribes to the shared task-messages
   * cache so the dialog keeps growing as new events arrive.
   */
  items?: TimelineItem[];
  isLive?: boolean;
  className?: string;
  title?: string;
  renderButton?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Optional content rendered above the transcript event list. Used to
   * surface autopilot webhook payloads inline with the run history.
   */
  headerSlot?: React.ReactNode;
  /** Optional step seq to focus when the transcript opens. */
  initialSeq?: number | null;
  /** Render inline inside a parent workbench instead of opening a nested Dialog. */
  embedded?: boolean;
  /** Optional back action shown in the header when rendered in embedded mode. */
  onBack?: () => void;
}

/**
 * Compact icon-button that opens the full transcript dialog. Used on any
 * surface that lists agent tasks (issue activity card, agent detail
 * activity tab). Owns its own dialog state and lazy-load — the parent
 * just drops it in.
 *
 * Three data modes:
 *  - Provided items: parent owns the timeline, we just render it.
 *  - Live cache: `isLive` with no provided items and a persisted task id —
 *    subscribe to the shared `["task-messages", taskId]` cache (seeded by the
 *    WS `task:message` stream) so the open dialog keeps growing in real time,
 *    and force a seq-merged backfill on open to heal any WS reconnect gap.
 *  - Lazy: terminal tasks fetch once on first click and cache locally.
 */
export function TranscriptButton({
  task,
  agentName,
  items: providedItems,
  isLive = false,
  className,
  title = "View transcript",
  renderButton = true,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  headerSlot,
  initialSeq,
  embedded = false,
  onBack,
}: TranscriptButtonProps) {
  const workspaceId = useOptionalWorkspaceId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState<unknown>(null);
  const [retryRead, setRetryRead] = useState(0);
  const [loadedItems, setLoadedItems] = useState<TimelineItem[] | null>(null);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;

  // Live cache mode: the running task feeds the shared task-messages cache, so
  // we render straight off that cache instead of a one-shot local snapshot.
  const liveCacheMode =
    isLive && providedItems === undefined && isTaskMessageTaskId(task.id);

  // Latch the live path for the duration of an open session. The parent flips
  // `isLive` to false the moment the task finishes; without the latch the
  // dialog would drop to empty `loadedItems` mid-view. Staying on the cache
  // path keeps every delivered seq on screen and lets the dialog take a final
  // authoritative backfill on the running→terminal transition.
  const [liveSession, setLiveSession] = useState(false);
  useEffect(() => {
    if (!open) {
      setLiveSession(false);
      return;
    }
    if (liveCacheMode) {
      setLiveSession(true);
    }
  }, [liveCacheMode, open]);

  // Live mode renders from the cache; lazy/provided modes from local state.
  const items = providedItems ?? loadedItems ?? [];

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (liveCacheMode) {
        setLiveSession(true);
        setOpen(true);
        return;
      }
      setOpen(true);
    },
    [liveCacheMode, setOpen],
  );

  useEffect(() => {
    if (!open || liveCacheMode || liveSession || providedItems !== undefined) return;
    let current = true;
    setLoading(true);
    setReadError(null);
    setLoadedItems(null);
    api.listTaskMessages(task.id, { workspaceId }).then((messages) => {
      if (current) setLoadedItems(buildTimeline(messages));
    }).catch((error: unknown) => {
      if (current) setReadError(error);
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [open, liveCacheMode, liveSession, providedItems, task.id, retryRead, workspaceId]);

  useEffect(() => {
    if (!open) return;

    const handleGlobalNavigate = () => {
      setOpen(false);
    };

    window.addEventListener("multica:navigate", handleGlobalNavigate);
    return () => {
      window.removeEventListener("multica:navigate", handleGlobalNavigate);
    };
  }, [open, setOpen]);

  return (
    <>
      {renderButton ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={handleClick}
                disabled={loading}
                aria-label={title}
                className={cn(
                  "text-muted-foreground hover:text-foreground",
                  className,
                )}
              />
            }
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <ScrollText className="size-3.5" />
            )}
          </TooltipTrigger>
          <TooltipContent>{title}</TooltipContent>
        </Tooltip>
      ) : null}

      {open &&
        (liveSession ? (
          <LiveTranscriptDialog
            task={task}
            agentName={agentName}
            isLive={isLive}
            onOpenChange={setOpen}
            headerSlot={headerSlot}
            initialSeq={initialSeq}
            embedded={embedded}
            onBack={onBack}
          />
        ) : (
          <AgentTranscriptDialog
            open={open}
            onOpenChange={setOpen}
            task={task}
            items={readError ? [] : items}
            readState={readError ? <TranscriptReadError error={readError} retry={() => setRetryRead((value) => value + 1)} /> : loading ? <Loader2 className="animate-spin" /> : undefined}
            agentName={agentName}
            isLive={isLive}
            headerSlot={headerSlot}
            initialSeq={initialSeq}
            embedded={embedded}
            onBack={onBack}
          />
        ))}
    </>
  );
}

interface LiveTranscriptDialogProps {
  task: AgentTask;
  agentName: string;
  isLive: boolean;
  onOpenChange: (open: boolean) => void;
  headerSlot?: React.ReactNode;
  initialSeq?: number | null;
  embedded?: boolean;
  onBack?: () => void;
}

/**
 * Live transcript view backed by the shared task-messages cache. Mounted only
 * while the dialog is open, so closed live rows hold no query subscription and
 * don't widen the baseline request volume.
 *
 * The cache observer is read-only (`enabled: false`): the WS `task:message`
 * handler is the live writer, and the backfill below is the only fetch here.
 * Keeping React Query from issuing its own refetch is deliberate — its result
 * would blind-replace the cache and could drop a seq that arrived mid-flight,
 * whereas the backfill merges by seq.
 */
function LiveTranscriptDialog({
  task,
  agentName,
  isLive,
  onOpenChange,
  headerSlot,
  initialSeq,
  embedded = false,
  onBack,
}: LiveTranscriptDialogProps) {
  const workspaceId = useOptionalWorkspaceId();
  const queryClient = useQueryClient();
  const [readError, setReadError] = useState<unknown>(null);
  const [retryRead, setRetryRead] = useState(0);
  const { data } = useQuery({
    ...taskMessagesOptions(task.id, workspaceId),
    enabled: false,
  });

  // Force a backfill on open, and again when the task reaches a terminal state.
  // `taskMessagesOptions` is `staleTime: Infinity`, so a plain subscription
  // never refetches — a WS reconnect gap (or the final tail of messages a
  // completed issue task never re-broadcasts) would otherwise leave a hole.
  // The query's `structuralSharing` folds this response into whatever the
  // realtime stream has already written, so neither side loses a seq.
  useEffect(() => {
    if (!isTaskMessageTaskId(task.id)) return;
    let cancelled = false;
    setReadError(null);
    const existing = queryClient.getQueryData<TaskMessagePayload[]>(
      chatKeys.taskMessages(task.id, workspaceId),
    );
    const hasTruncated =
      existing?.some((m) => m.output_truncated === true) ?? false;
    const sinceSeq = hasTruncated
      ? undefined
      : contiguousTaskMessageSinceSeq(existing);
    const reqOpts: { workspaceId?: string; since?: number } =
      sinceSeq !== undefined ? { workspaceId, since: sinceSeq } : { workspaceId };
    api
      .listTaskMessages(task.id, reqOpts)
      .then((msgs) => {
        if (cancelled) return;
        queryClient.setQueryData<TaskMessagePayload[]>(
          chatKeys.taskMessages(task.id, workspaceId),
          (prev) => (prev && prev.length > 0 ? mergeTaskMessagesBySeq(prev, msgs) : msgs),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setReadError(err);
          queryClient.removeQueries({ queryKey: chatKeys.taskMessages(task.id, workspaceId), exact: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [task.id, isLive, queryClient, retryRead, workspaceId]);

  const items = useMemo(() => buildTimeline(data ?? []), [data]);

  return (
    <AgentTranscriptDialog
      open
      onOpenChange={onOpenChange}
      task={task}
      items={readError ? [] : items}
      readState={readError ? <TranscriptReadError error={readError} retry={() => setRetryRead((value) => value + 1)} /> : undefined}
      agentName={agentName}
      isLive={isLive}
      headerSlot={headerSlot}
      initialSeq={initialSeq}
      embedded={embedded}
      onBack={onBack}
    />
  );
}

function TranscriptReadError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useT("common");
  const status = error instanceof ApiError ? error.status : 0;
  return <div role="alert" className="space-y-2 p-4 text-body">
    <p>{status === 401 || status === 403 ? t(($) => $.task_failure.denied) : status === 404 ? t(($) => $.task_failure.unavailable) : t(($) => $.task_failure.transcript_error)}</p>
    <Button variant="outline" size="sm" onClick={retry}>{t(($) => $.task_failure.retry)}</Button>
  </div>;
}
