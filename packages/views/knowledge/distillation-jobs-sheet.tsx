"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Filter,
  Inbox,
  Loader2,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import type {
  KnowledgeDistillationJob,
  KnowledgeDistillationJobStatus,
  KnowledgeSourceType,
} from "@multica/core/types";
import {
  knowledgeDistillationJobsOptions,
  useRetryKnowledgeDistillationJob,
} from "@multica/core/knowledge";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

type JobStatusFilter = "all" | KnowledgeDistillationJobStatus;

const STATUS_FILTERS: readonly JobStatusFilter[] = [
  "all",
  "failed",
  "skipped",
  "queued",
  "running",
  "completed",
];

function formatJobTimestamp(iso: string | null, language?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const isZh = language?.toLowerCase().startsWith("zh");
  try {
    return new Intl.DateTimeFormat(isZh ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export interface DistillationJobsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenDocument: (docId: string) => void;
}

export function DistillationJobsSheet({
  open,
  onOpenChange,
  onOpenDocument,
}: DistillationJobsSheetProps) {
  const { t, i18n } = useT("knowledge");
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>("all");
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const queryParams =
    statusFilter === "all" ? { limit: 50 } : { status: statusFilter, limit: 50 };

  const {
    data: jobs = [],
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useQuery({
    ...knowledgeDistillationJobsOptions(queryParams),
    enabled: open,
  });

  const retryMutation = useRetryKnowledgeDistillationJob();

  const sourceLabel = (source: KnowledgeSourceType) => {
    switch (source) {
      case "chat":
        return t(($) => $.source.chat);
      case "issue":
        return t(($) => $.source.issue);
      case "code_review":
        return t(($) => $.source.code_review);
      default:
        return t(($) => $.source.manual);
    }
  };

  const statusLabel = (status: KnowledgeDistillationJobStatus) => {
    switch (status) {
      case "queued":
        return t(($) => $.distillation_jobs.status.queued);
      case "running":
        return t(($) => $.distillation_jobs.status.running);
      case "completed":
        return t(($) => $.distillation_jobs.status.completed);
      case "skipped":
        return t(($) => $.distillation_jobs.status.skipped);
      case "failed":
      default:
        return t(($) => $.distillation_jobs.status.failed);
    }
  };

  const renderStatusIcon = (status: KnowledgeDistillationJobStatus) => {
    switch (status) {
      case "queued":
        return <Clock className="size-3" aria-hidden="true" />;
      case "running":
        return (
          <Loader2
            className="size-3 motion-safe:animate-spin"
            aria-hidden="true"
          />
        );
      case "completed":
        return <CheckCircle2 className="size-3" aria-hidden="true" />;
      case "skipped":
        return <SkipForward className="size-3" aria-hidden="true" />;
      case "failed":
      default:
        return <AlertCircle className="size-3" aria-hidden="true" />;
    }
  };

  const statusBadgeVariant = (
    status: KnowledgeDistillationJobStatus,
  ): "destructive" | "success" | "brand" | "secondary" => {
    switch (status) {
      case "failed":
        return "destructive";
      case "completed":
        return "success";
      case "running":
      case "queued":
        return "brand";
      case "skipped":
      default:
        return "secondary";
    }
  };

  const formatErrorCode = (errorCode: string): string => {
    const trimmed = errorCode.trim();
    if (!trimmed) return "";
    switch (trimmed) {
      case "llm_unconfigured":
      case "llm_not_configured":
        return t(($) => $.distillation_jobs.error_reasons.llm_not_configured);
      case "not_worthy":
        return t(($) => $.distillation_jobs.error_reasons.not_worthy);
      case "too_few_messages":
        return t(($) => $.distillation_jobs.error_reasons.too_few_messages);
      case "empty_transcript":
        return t(($) => $.distillation_jobs.error_reasons.empty_transcript);
      case "source_not_found":
        return t(($) => $.distillation_jobs.error_reasons.source_not_found);
      default:
        return trimmed;
    }
  };

  const handleRetry = async (job: KnowledgeDistillationJob) => {
    setRetryingId(job.id);
    try {
      await retryMutation.mutateAsync(job.id);
      toast.success(t(($) => $.distillation_jobs.retry_queued_toast));
    } catch {
      toast.error(t(($) => $.distillation_jobs.retry_failed_toast));
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-lg"
      >
        <SheetHeader className="gap-1 border-b border-border px-5 py-4">
          <SheetTitle className="flex items-center gap-2 text-title-sm">
            <Sparkles className="size-4 text-brand" aria-hidden="true" />
            <span>{t(($) => $.distillation_jobs.title)}</span>
          </SheetTitle>
          <SheetDescription className="text-caption text-muted-foreground">
            {t(($) => $.distillation_jobs.description)}
          </SheetDescription>
        </SheetHeader>

        {/* Status filter pills + refresh toolbar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-page-canvas/60 px-5 py-2.5">
          <div
            role="group"
            aria-label={t(($) => $.distillation_jobs.filter_label)}
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            {STATUS_FILTERS.map((filter) => {
              const active = statusFilter === filter;
              const label =
                filter === "all"
                  ? t(($) => $.distillation_jobs.filter_all)
                  : statusLabel(filter);
              return (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(filter)}
                  className={cn(
                    "inline-flex min-h-7 items-center justify-center rounded-full border px-2.5 text-caption transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    active
                      ? "border-brand/28 bg-brand/7 font-semibold text-brand hover:bg-brand/12 dark:border-brand/45 dark:bg-brand/12 dark:hover:bg-brand/18"
                      : "border-border bg-surface font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="h-4 w-px bg-border" aria-hidden="true" />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-busy={isFetching}
              aria-label={t(($) => $.distillation_jobs.refresh)}
              title={t(($) => $.distillation_jobs.refresh)}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  isFetching && "motion-safe:animate-spin",
                )}
                aria-hidden="true"
              />
            </Button>
          </div>
        </div>

        {/* Job list body */}
        <div className="flex flex-1 flex-col overflow-y-auto px-5 py-4">
          {isLoading ? (
            <div className="space-y-3" role="status">
              <span className="sr-only">
                {t(($) => $.distillation_jobs.loading)}
              </span>
              {Array.from({ length: 4 }).map((_, idx) => (
                <Skeleton key={idx} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-page-canvas px-4 py-8 text-center">
              <p className="text-body text-muted-foreground">
                {t(($) => $.distillation_jobs.load_failed)}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refetch()}
              >
                {t(($) => $.errors.retry)}
              </Button>
            </div>
          ) : jobs.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
              <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted text-faint-foreground">
                {statusFilter === "all" ? (
                  <Inbox className="size-4.5" aria-hidden="true" />
                ) : (
                  <Filter className="size-4.5" aria-hidden="true" />
                )}
              </div>
              <p className="text-body font-medium text-foreground">
                {statusFilter === "all"
                  ? t(($) => $.distillation_jobs.empty_title)
                  : t(($) => $.distillation_jobs.empty_filtered_title, {
                      status: statusLabel(statusFilter),
                    })}
              </p>
              <p className="max-w-xs text-caption text-muted-foreground">
                {statusFilter === "all"
                  ? t(($) => $.distillation_jobs.empty_description)
                  : t(($) => $.distillation_jobs.empty_filtered_description)}
              </p>
              {statusFilter !== "all" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1.5"
                  onClick={() => setStatusFilter("all")}
                >
                  {t(($) => $.distillation_jobs.reset_filter)}
                </Button>
              )}
            </div>
          ) : (
            <ul className="space-y-2.5">
              {jobs.map((job) => {
                const canRetry =
                  job.status === "failed" || job.status === "skipped";
                const isRetrying = retryingId === job.id;
                const reasonText = formatErrorCode(job.error_code);
                const timestamp = formatJobTimestamp(
                  job.completed_at ?? job.updated_at ?? job.created_at,
                  i18n?.language,
                );

                return (
                  <li
                    key={job.id}
                    className="rounded-xl border border-border bg-surface p-3.5 shadow-[var(--surface-shadow)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Badge
                          variant={statusBadgeVariant(job.status)}
                          className="gap-1 text-micro font-medium"
                        >
                          {renderStatusIcon(job.status)}
                          <span>{statusLabel(job.status)}</span>
                        </Badge>
                        <span className="text-label font-medium text-foreground">
                          {sourceLabel(job.source_type)}
                        </span>
                        <span className="text-micro text-muted-foreground">
                          ·{" "}
                          {job.trigger_mode === "manual"
                            ? t(($) => $.list.badge_manual)
                            : t(($) => $.list.badge_auto)}
                        </span>
                      </div>
                      {timestamp && (
                        <span className="shrink-0 text-micro text-muted-foreground tabular-nums">
                          {timestamp}
                        </span>
                      )}
                    </div>

                    {reasonText && (
                      <p className="mt-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-caption text-muted-foreground [overflow-wrap:anywhere]">
                        <span className="font-medium text-foreground">
                          {t(($) => $.distillation_jobs.reason_prefix)}
                        </span>{" "}
                        {reasonText}
                      </p>
                    )}

                    {(canRetry || job.result_document_id) && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-2">
                        {job.result_document_id && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              onOpenChange(false);
                              onOpenDocument(job.result_document_id!);
                            }}
                          >
                            <ExternalLink
                              className="size-3"
                              aria-hidden="true"
                            />
                            <span>
                              {t(($) => $.distillation_jobs.open_draft)}
                            </span>
                          </Button>
                        )}
                        {canRetry && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            disabled={isRetrying || retryMutation.isPending}
                            onClick={() => void handleRetry(job)}
                          >
                            {isRetrying ? (
                              <Loader2
                                className="size-3 motion-safe:animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <RotateCcw
                                className="size-3"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              {t(($) => $.distillation_jobs.retry_job)}
                            </span>
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
