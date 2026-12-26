"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, BookMarked, ChevronRight } from "lucide-react";
import { useCollaborationScope } from "@multica/core/collaboration";
import {
  useTaskKnowledgePreparation,
  type TaskKnowledgePreparationView,
} from "@multica/core/issues";
import { accountPath } from "@multica/core/paths/account";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../../navigation";
import { useLocale, useT } from "../../i18n";

type TaskKnowledgePreparation = TaskKnowledgePreparationView["preparations"][number];
type TaskKnowledgeEntry = TaskKnowledgePreparation["entries"][number];

export interface TaskKnowledgePanelProps {
  workspaceId: string;
  issueId: string;
  taskId: string;
  variant?: "disclosure" | "embedded" | "inline";
  defaultOpen?: boolean;
}

export interface TaskKnowledgeTriggerProps {
  workspaceId: string;
  issueId: string;
  taskId: string;
  compact?: boolean;
  className?: string;
}

function formatPreparedTime(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(locale);
}

function compareClaimGeneration(a: TaskKnowledgePreparation, b: TaskKnowledgePreparation): number {
  const diff = BigInt(a.claim_generation) - BigInt(b.claim_generation);
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

function isAttentionOutcome(outcome: TaskKnowledgePreparation["attempts"][number]["outcome"]): boolean {
  return outcome === "refused" || outcome === "unknown";
}

function TaskKnowledgeAudit({
  preparations,
  hasAttention,
  locale,
}: {
  preparations: TaskKnowledgePreparation[];
  hasAttention: boolean;
  locale: string;
}) {
  const { t } = useT("issues");
  const [auditOpen, setAuditOpen] = useState(hasAttention);

  return (
    <details
      className="rounded-md border border-border bg-muted/30 p-2.5 text-caption"
      open={auditOpen}
      onToggle={(event) => setAuditOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
        <span>{t(($) => $.taskKnowledge.auditTitle)}</span>
        {hasAttention && (
          <Badge
            variant="outline"
            className="border-warning/40 bg-warning/10 text-warning-foreground"
          >
            <AlertTriangle className="size-3" />
            {t(($) => $.taskKnowledge.auditAttention)}
          </Badge>
        )}
      </summary>
      <div className="mt-2.5 space-y-3">
        {preparations.map((preparation) => (
          <section className="space-y-1.5" key={preparation.claim_generation}>
            <h4 className="font-medium text-foreground">
              {t(($) => $.taskKnowledge.claim, { generation: preparation.claim_generation })}
            </h4>
            {preparation.state === "claimed" ? (
              <p className="text-muted-foreground">{t(($) => $.taskKnowledge.claimed)}</p>
            ) : (
              <>
                <p className="text-muted-foreground">
                  {t(($) => $.taskKnowledge.prepared)}
                  {preparation.prepared_at && (
                    <>
                      {" · "}
                      <time dateTime={preparation.prepared_at}>
                        {formatPreparedTime(preparation.prepared_at, locale)}
                      </time>
                    </>
                  )}
                </p>
                {preparation.attempts.map((attempt) => (
                  <div key={attempt.sequence} className="space-y-1 border-l border-border pl-2.5">
                    <p className="font-medium text-foreground">
                      {t(($) => $.taskKnowledge.attempt, { sequence: attempt.sequence })}
                    </p>
                    <ul className="space-y-0.5 text-muted-foreground">
                      {attempt.authorized && <li>{t(($) => $.taskKnowledge.authorized)}</li>}
                      {attempt.process_started && <li>{t(($) => $.taskKnowledge.started)}</li>}
                      {attempt.session_observed && <li>{t(($) => $.taskKnowledge.session)}</li>}
                      <li
                        className={cn(
                          isAttentionOutcome(attempt.outcome) && "font-medium text-warning-foreground",
                        )}
                      >
                        {t(($) => $.taskKnowledge.outcomes[attempt.outcome])}
                      </li>
                    </ul>
                  </div>
                ))}
              </>
            )}
          </section>
        ))}
      </div>
    </details>
  );
}

function TaskKnowledgeContent({
  value,
  isPending,
  isError,
  onRetry,
}: {
  value: TaskKnowledgePreparationView | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  const { t } = useT("issues");
  const locale = useLocale();

  const recordedSummary = useMemo(() => {
    if (value?.record_state !== "recorded") return null;
    const sorted = [...value.preparations].sort(compareClaimGeneration);
    const byCandidate = new Map<string, { entry: TaskKnowledgeEntry; preparedAt: string | null }>();
    let hasRestricted = false;
    let hasPreparedAvailable = false;
    let hasAuditAttention = false;

    for (const preparation of sorted) {
      if (preparation.state === "prepared") {
        if (preparation.entries_access === "restricted") {
          hasRestricted = true;
        } else {
          hasPreparedAvailable = true;
          for (const entry of preparation.entries) {
            byCandidate.set(entry.candidate_id, {
              entry,
              preparedAt: preparation.prepared_at,
            });
          }
        }
      }
      if (preparation.attempts.some((attempt) => isAttentionOutcome(attempt.outcome))) {
        hasAuditAttention = true;
      }
    }

    const hasClaimedOnly = sorted.every((preparation) => preparation.state === "claimed");

    return {
      preparations: sorted,
      entries: [...byCandidate.values()],
      hasRestricted,
      hasPreparedAvailable,
      hasClaimedOnly,
      hasAuditAttention,
    };
  }, [value]);

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      {isPending && (
        <p role="status" className="text-body text-muted-foreground">
          {t(($) => $.taskKnowledge.loading)}
        </p>
      )}
      {isError && (
        <div role="alert" className="space-y-2">
          <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.unavailable)}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t(($) => $.taskKnowledge.retry)}
          </Button>
        </div>
      )}
      {value?.record_state === "not_recorded" && (
        <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.notRecorded)}</p>
      )}
      {value?.record_state === "unavailable" && (
        <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.unavailable)}</p>
      )}
      {recordedSummary && (
        <>
          {recordedSummary.entries.length > 0 && (
            <ul className="space-y-2">
              {recordedSummary.entries.map(({ entry, preparedAt }) => {
                const isInactive = entry.current_status !== "active";
                return (
                  <li
                    key={entry.candidate_id}
                    className="space-y-2 rounded-md border border-border bg-background p-3"
                  >
                    <p className="text-body font-medium text-foreground">{entry.summary}</p>
                    <div className="flex flex-wrap items-center gap-1.5 text-caption">
                      <Badge variant="secondary">
                        {t(($) => $.taskKnowledge.targets[entry.target_label])}
                      </Badge>
                      <Badge variant="outline">
                        {t(($) => $.taskKnowledge.version, { version: entry.version })}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={cn(
                          isInactive
                            ? "border-warning/40 bg-warning/10 text-warning-foreground"
                            : "border-border bg-muted/40 text-foreground",
                        )}
                      >
                        {t(($) => $.taskKnowledge.currentStatus[entry.current_status])}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
                      {preparedAt ? (
                        <span>
                          {t(($) => $.taskKnowledge.prepared)}
                          {" · "}
                          <time dateTime={preparedAt}>
                            {formatPreparedTime(preparedAt, locale)}
                          </time>
                        </span>
                      ) : (
                        <span />
                      )}
                      <AppLink
                        className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
                        href={accountPath({
                          view: "participating",
                          issueId: entry.source_issue_id,
                          knowledgeCandidateId: entry.candidate_id,
                        })}
                      >
                        {t(($) => $.taskKnowledge.source)}
                      </AppLink>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Privacy invariant: never render candidate counts or expiry metadata when restricted. */}
          {recordedSummary.hasRestricted && (
            <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.restricted)}</p>
          )}

          {!recordedSummary.hasRestricted &&
            recordedSummary.entries.length === 0 &&
            (recordedSummary.hasPreparedAvailable ? (
              <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.empty)}</p>
            ) : recordedSummary.hasClaimedOnly ? (
              <p className="text-body text-muted-foreground">{t(($) => $.taskKnowledge.claimed)}</p>
            ) : null)}

          <TaskKnowledgeAudit
            key={recordedSummary.hasAuditAttention ? "attention" : "normal"}
            preparations={recordedSummary.preparations}
            hasAttention={recordedSummary.hasAuditAttention}
            locale={locale}
          />
        </>
      )}
      <p className="text-caption text-muted-foreground">{t(($) => $.taskKnowledge.description)}</p>
    </div>
  );
}

/** Only ordinary issue callers supply this scope; opening the disclosure starts the read. */
export function TaskKnowledgePanel({
  workspaceId,
  issueId,
  taskId,
  variant = "disclosure",
  defaultOpen = false,
}: TaskKnowledgePanelProps) {
  const { t } = useT("issues");
  const scope = useCollaborationScope();
  const [open, setOpen] = useState(defaultOpen);
  const enabled = variant === "embedded" ? true : open;
  const query = useTaskKnowledgePreparation(scope, workspaceId, issueId, taskId, enabled);
  const value = enabled && !query.isError ? query.data?.value : undefined;

  if (variant === "embedded") {
    return (
      <TaskKnowledgeContent
        value={value}
        isPending={query.isPending}
        isError={query.isError}
        onRetry={() => void query.refetch()}
      />
    );
  }

  if (variant === "inline") {
    return (
      <details
        data-inline-slot=""
        className="min-w-0 text-caption"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="flex min-h-8.5 cursor-pointer list-none items-center gap-2 px-4 py-1.5 font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-faint-foreground transition-transform",
              open && "rotate-90",
            )}
          />
          <BookMarked aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span>{t(($) => $.taskKnowledge.title)}</span>
        </summary>
        {open && (
          <div className="max-h-80 overflow-auto border-t border-border/60 bg-muted/20 px-4 py-3">
            <TaskKnowledgeContent
              value={value}
              isPending={query.isPending}
              isError={query.isError}
              onRetry={() => void query.refetch()}
            />
          </div>
        )}
      </details>
    );
  }

  return (
    <details
      className="min-w-0 rounded-md border border-border p-3 text-body"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">{t(($) => $.taskKnowledge.title)}</summary>
      {open && (
        <div className="mt-3 max-h-80 overflow-auto">
          <TaskKnowledgeContent
            value={value}
            isPending={query.isPending}
            isError={query.isError}
            onRetry={() => void query.refetch()}
          />
        </div>
      )}
    </details>
  );
}

/** First-class entry point for ordinary issue execution views; reads only while the dialog is open. */
export function TaskKnowledgeTrigger({
  workspaceId,
  issueId,
  taskId,
  compact = false,
  className,
}: TaskKnowledgeTriggerProps) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);

  return (
    <>
      {compact ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(true);
                }}
                aria-label={t(($) => $.taskKnowledge.triggerLabel)}
                className={cn(
                  "text-muted-foreground hover:text-foreground",
                  className,
                )}
              />
            }
          >
            <BookMarked className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{t(($) => $.taskKnowledge.triggerTooltip)}</TooltipContent>
        </Tooltip>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) => {
            event.stopPropagation();
            setOpen(true);
          }}
          title={t(($) => $.taskKnowledge.triggerTooltip)}
          className={cn("h-7 gap-1 px-2 text-micro", className)}
        >
          <BookMarked className="size-3" />
          {t(($) => $.taskKnowledge.triggerLabel)}
        </Button>
      )}
      {open && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            className="sm:max-w-lg"
            showMaximizeButton={false}
            closeLabel={t(($) => $.taskKnowledge.closeDialog)}
          >
            <DialogHeader>
              <DialogTitle>{t(($) => $.taskKnowledge.title)}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <TaskKnowledgePanel
                workspaceId={workspaceId}
                issueId={issueId}
                taskId={taskId}
                variant="embedded"
                defaultOpen
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
