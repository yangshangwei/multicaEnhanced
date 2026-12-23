"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import {
  useCreateOrUpdateTaskCodeReviewPR,
  useTaskCodeReviewPRContext,
} from "@multica/core/code-review";
import type { TaskCodeReviewRepoSummary } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

interface CodeReviewPRDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  taskId: string;
  issueId?: string;
  repos?: TaskCodeReviewRepoSummary[];
  initialRepoPath?: string;
}

function formatPRRef(provider: string, number: number): string {
  return provider === "gitlab" ? `!${number}` : `#${number}`;
}

function formatPRKind(provider: string): string {
  return provider === "gitlab" ? "MR" : "PR";
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "message" in err) {
    const msg = String((err as { message?: unknown }).message ?? "").trim();
    if (msg) return msg;
  }
  return fallback;
}

function isPRAlreadyExistsConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "status" in err ? (err as { status?: unknown }).status : undefined;
  const directCode = "code" in err ? (err as { code?: unknown }).code : undefined;
  const body = "body" in err ? (err as { body?: unknown }).body : undefined;
  const bodyCode =
    body && typeof body === "object" && "code" in body
      ? (body as { code?: unknown }).code
      : undefined;
  return status === 409 && (directCode === "pr_already_exists" || bodyCode === "pr_already_exists");
}

type PRFormField = "baseBranch" | "title" | "body" | "draft" | "pushBranch";

export function CodeReviewPRDialog({
  open,
  onOpenChange,
  workspaceId,
  taskId,
  issueId,
  repos = [],
  initialRepoPath,
}: CodeReviewPRDialogProps) {
  const { t } = useT("issues");

  const defaultRepoPath = useMemo(() => {
    if (initialRepoPath) return initialRepoPath;
    if (repos.length <= 1) return repos[0]?.repo_path ?? "";
    const withChangesAndRemote = repos.find(
      (r) => r.total_files > 0 && Boolean(r.remote_url),
    );
    if (withChangesAndRemote) return withChangesAndRemote.repo_path;
    const withRemote = repos.find((r) => Boolean(r.remote_url));
    if (withRemote) return withRemote.repo_path;
    return repos[0]?.repo_path ?? "";
  }, [initialRepoPath, repos]);

  const [selectedRepoPath, setSelectedRepoPath] = useState(defaultRepoPath);
  const [baseBranch, setBaseBranch] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [pushBranch, setPushBranch] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflictAlreadyExists, setConflictAlreadyExists] = useState(false);
  const [initializedKey, setInitializedKey] = useState("");
  const dirtyFieldsRef = useRef<Set<PRFormField>>(new Set());

  useEffect(() => {
    if (!open) return;
    dirtyFieldsRef.current.clear();
    setSelectedRepoPath(defaultRepoPath);
    setSubmitError(null);
    setConflictAlreadyExists(false);
    setInitializedKey("");
  }, [open, taskId, defaultRepoPath]);

  const {
    data: prContext,
    isLoading: loadingContext,
    isFetching: refreshingContext,
    error: contextError,
    refetch,
  } = useTaskCodeReviewPRContext(workspaceId, taskId, {
    enabled: open && Boolean(workspaceId && taskId),
    repoPath: selectedRepoPath,
  });

  const createOrUpdatePR = useCreateOrUpdateTaskCodeReviewPR(
    workspaceId,
    taskId,
    issueId,
  );

  // Sync form defaults per (taskId, repoPath, existing_pr number) load without
  // overwriting any fields the user has already edited.
  useEffect(() => {
    if (!open || !prContext) return;
    const key = [
      taskId,
      selectedRepoPath,
      prContext.provider,
      prContext.repo_label ?? "",
      prContext.existing_pr?.number ?? 0,
      prContext.branch_pushed ? "1" : "0",
      prContext.can_push_from_daemon ? "1" : "0",
    ].join("|");
    if (initializedKey === key) return;

    const existing = prContext.existing_pr;
    const dirty = dirtyFieldsRef.current;
    const nextBase =
      existing?.base_branch ||
      prContext.base_branch ||
      prContext.default_branch ||
      prContext.branches[0] ||
      "main";

    if (!dirty.has("baseBranch")) {
      setBaseBranch(nextBase);
    }
    if (!dirty.has("title")) {
      setTitle(existing?.title || prContext.suggested_title || "");
    }
    if (!dirty.has("body")) {
      setBody(
        existing?.body && existing.body.trim().length > 0
          ? existing.body
          : prContext.suggested_body || "",
      );
    }
    if (!dirty.has("draft")) {
      setDraft(existing?.draft ?? false);
    }
    if (!dirty.has("pushBranch")) {
      setPushBranch(!prContext.branch_pushed && prContext.can_push_from_daemon);
    }
    if (existing) {
      setConflictAlreadyExists(false);
    }
    setSubmitError(null);
    setInitializedKey(key);
  }, [open, taskId, selectedRepoPath, prContext, initializedKey]);

  const resolveReasonText = (code?: string): string => {
    switch (code) {
      case "remote_url_missing":
        return t(($) => $.code_review.pr_reason_remote_url_missing);
      case "github_app_not_configured":
        return t(($) => $.code_review.pr_reason_github_app_not_configured);
      case "github_installation_missing":
        return t(($) => $.code_review.pr_reason_github_installation_missing);
      case "github_installation_lookup_failed":
        return t(
          ($) => $.code_review.pr_reason_github_installation_lookup_failed,
        );
      case "github_pr_permission_required":
        return t(($) => $.code_review.pr_reason_github_pr_permission_required);
      case "github_api_error":
        return t(($) => $.code_review.pr_reason_github_api_error);
      case "gitlab_connection_missing":
        return t(($) => $.code_review.pr_reason_gitlab_connection_missing);
      case "gitlab_credentials_unavailable":
        return t(
          ($) => $.code_review.pr_reason_gitlab_credentials_unavailable,
        );
      case "gitlab_mr_permission_required":
        return t(($) => $.code_review.pr_reason_gitlab_mr_permission_required);
      case "unsupported_remote_provider":
        return t(($) => $.code_review.pr_reason_unsupported_remote_provider);
      case "daemon_offline":
        return t(($) => $.code_review.pr_reason_daemon_offline);
      case "in_place_no_branch_commit":
        return t(($) => $.code_review.pr_reason_in_place_no_branch_commit);
      case "local_path_unavailable":
        return t(($) => $.code_review.pr_reason_local_path_unavailable);
      case "default_branch_cannot_open_pr":
        return t(($) => $.code_review.pr_reason_default_branch_cannot_open_pr);
      case "branch_missing":
        return t(($) => $.code_review.pr_reason_branch_missing);
      default:
        return code || t(($) => $.code_review.pr_failed_toast);
    }
  };

  const existingPR = prContext?.existing_pr ?? null;
  const provider = prContext?.provider ?? "unsupported";
  const kind = formatPRKind(provider);
  const existingRef = existingPR
    ? formatPRRef(existingPR.provider, existingPR.number)
    : "";

  const branchOptions = useMemo(() => {
    const set = new Set<string>();
    if (baseBranch) set.add(baseBranch);
    if (prContext?.base_branch) set.add(prContext.base_branch);
    if (prContext?.default_branch) set.add(prContext.default_branch);
    for (const b of prContext?.branches ?? []) {
      if (b && b !== prContext?.branch_name) {
        set.add(b);
      }
    }
    return Array.from(set);
  }, [baseBranch, prContext]);

  const reviewSnippet = prContext?.review_summary_snippet?.trim() ?? "";
  const summaryAlreadyIncluded =
    Boolean(reviewSnippet) && body.includes(reviewSnippet);

  const isContextBlocked = Boolean(
    !prContext ||
      !prContext.credentials_configured ||
      prContext.unavailable_reason ||
      provider === "unsupported",
  );
  const needsPush = Boolean(prContext && !prContext.branch_pushed);
  const pushSatisfied = Boolean(
    prContext &&
      (prContext.branch_pushed ||
        (pushBranch && prContext.can_push_from_daemon)),
  );
  const canSubmit =
    !loadingContext &&
    !createOrUpdatePR.isPending &&
    !isContextBlocked &&
    pushSatisfied &&
    title.trim().length > 0 &&
    baseBranch.trim().length > 0;

  const handleInsertReviewSummary = () => {
    if (!reviewSnippet || summaryAlreadyIncluded) return;
    dirtyFieldsRef.current.add("body");
    setBody((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed}\n\n${reviewSnippet}` : reviewSnippet;
    });
  };

  const submitPR = async (forceUpdateExisting = false) => {
    if (!canSubmit || !prContext) return;
    setSubmitError(null);
    setConflictAlreadyExists(false);
    try {
      const result = await createOrUpdatePR.mutateAsync({
        repo_path: selectedRepoPath || prContext.repo_path || undefined,
        repo_url: prContext.remote_url || undefined,
        base_branch: baseBranch.trim(),
        title: title.trim(),
        body: body.trim(),
        draft: existingPR ? existingPR.draft : draft,
        push_branch: pushBranch && prContext.can_push_from_daemon,
        update_existing: forceUpdateExisting || Boolean(existingPR),
      });
      const createdKind = formatPRKind(result.pull_request.provider);
      const createdRef = formatPRRef(
        result.pull_request.provider,
        result.pull_request.number,
      );
      const message =
        result.action === "updated"
          ? t(($) => $.code_review.pr_updated_toast, {
              kind: createdKind,
              ref: createdRef,
            })
          : t(($) => $.code_review.pr_created_toast, {
              kind: createdKind,
              ref: createdRef,
            });
      toast.success(message, {
        action: result.pull_request.html_url
          ? {
              label: t(($) => $.code_review.pr_open_external),
              onClick: () => {
                window.open(
                  result.pull_request.html_url,
                  "_blank",
                  "noopener,noreferrer",
                );
              },
            }
          : undefined,
      });
      onOpenChange(false);
    } catch (err) {
      if (isPRAlreadyExistsConflict(err)) {
        setConflictAlreadyExists(true);
        setSubmitError(null);
        // Refresh context in the background so existing_pr metadata updates
        // without clobbering any dirty user fields.
        void refetch();
        return;
      }
      const msg = extractErrorMessage(
        err,
        t(($) => $.code_review.pr_failed_toast),
      );
      setSubmitError(msg);
      toast.error(msg);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPR(false);
  };

  const handleDialogOpenChange = (
    nextOpen: boolean,
    eventDetails?: { cancel?: () => void },
  ) => {
    if (!nextOpen && createOrUpdatePR.isPending) {
      eventDetails?.cancel?.();
      return;
    }
    onOpenChange(nextOpen);
  };

  const submitLabel = (() => {
    if (createOrUpdatePR.isPending) {
      return pushBranch
        ? t(($) => $.code_review.pr_pushing_and_submitting)
        : t(($) => $.code_review.pr_submitting);
    }
    if (existingPR) {
      return pushBranch
        ? t(($) => $.code_review.pr_submit_push_and_update, {
            kind,
            ref: existingRef,
          })
        : t(($) => $.code_review.pr_submit_update, {
            kind,
            ref: existingRef,
          });
    }
    return pushBranch
      ? t(($) => $.code_review.pr_submit_push_and_create, { kind })
      : t(($) => $.code_review.pr_submit_create, { kind });
  })();

  return (
    <Dialog
      open={open}
      onOpenChange={handleDialogOpenChange}
      disablePointerDismissal={createOrUpdatePR.isPending}
    >
      <DialogContent
        data-testid="code-review-pr-dialog"
        className="sm:max-w-xl"
        showMaximizeButton={false}
        showCloseButton={!createOrUpdatePR.isPending}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-body font-semibold">
            <GitPullRequest className="size-4 shrink-0 text-muted-foreground" />
            <span>
              {existingPR
                ? t(($) => $.code_review.pr_dialog_update_title)
                : t(($) => $.code_review.pr_dialog_create_title)}
            </span>
          </DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            {t(($) => $.code_review.pr_dialog_subtitle)}
          </DialogDescription>
        </DialogHeader>

        {repos.length > 1 && (
          <div className="space-y-1">
            <label
              htmlFor="code-review-pr-repo"
              className="text-label font-medium text-foreground"
            >
              {t(($) => $.code_review.pr_repo_selector_label)}
            </label>
            <select
              id="code-review-pr-repo"
              data-testid="code-review-pr-repo-select"
              value={selectedRepoPath}
              onChange={(e) => {
                dirtyFieldsRef.current.clear();
                setSelectedRepoPath(e.target.value);
                setConflictAlreadyExists(false);
                setInitializedKey("");
              }}
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-caption text-foreground focus:border-brand focus:outline-none"
            >
              {repos.map((r) => (
                <option key={r.repo_path || "."} value={r.repo_path}>
                  {r.repo_path || t(($) => $.code_review.repo_root_fallback)} (
                  {r.git_branch || "HEAD"})
                </option>
              ))}
            </select>
          </div>
        )}

        {loadingContext ? (
          <div
            data-testid="code-review-pr-loading"
            className="flex items-center justify-center gap-2 py-8 text-caption text-muted-foreground"
          >
            <Loader2 className="size-4 animate-spin" />
            <span>{t(($) => $.code_review.pr_loading_context)}</span>
          </div>
        ) : contextError ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-caption text-destructive-foreground">
            {extractErrorMessage(
              contextError,
              t(($) => $.code_review.pr_failed_toast),
            )}
          </div>
        ) : prContext ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            {/* Repository & provider strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span
                  data-testid="code-review-pr-provider-badge"
                  className={cn(
                    "inline-flex items-center rounded-full border px-2 py-0.5 text-micro font-medium",
                    provider === "github"
                      ? "border-border bg-card text-foreground"
                      : provider === "gitlab"
                        ? "border-warning/35 bg-warning/10 text-warning-foreground"
                        : "border-destructive/30 bg-destructive/10 text-destructive-foreground",
                  )}
                >
                  {provider === "github"
                    ? t(($) => $.code_review.pr_provider_github)
                    : provider === "gitlab"
                      ? t(($) => $.code_review.pr_provider_gitlab)
                      : t(($) => $.code_review.pr_provider_unsupported)}
                </span>
                {prContext.repo_label && (
                  <span
                    data-testid="code-review-pr-repo-label"
                    className="truncate font-mono text-caption font-medium text-foreground"
                  >
                    {prContext.repo_label}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {existingPR && existingPR.html_url && (
                  <a
                    data-testid="code-review-pr-existing-link"
                    href={existingPR.html_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-micro font-medium text-success-foreground hover:bg-success/15"
                  >
                    <span>
                      {kind} {existingRef}
                    </span>
                    <ExternalLink className="size-3" />
                  </a>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={refreshingContext || createOrUpdatePR.isPending}
                  onClick={() => {
                    setInitializedKey("");
                    void refetch();
                  }}
                  className="h-6 gap-1 px-2 text-micro"
                >
                  <RefreshCw
                    className={cn(
                      "size-3",
                      refreshingContext && "animate-spin",
                    )}
                  />
                  {t(($) => $.code_review.pr_refresh_context)}
                </Button>
              </div>
            </div>

            {/* Blocking reason alert */}
            {isContextBlocked && (
              <div
                data-testid="code-review-pr-unavailable-alert"
                className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-caption text-warning-foreground"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{resolveReasonText(prContext.unavailable_reason)}</span>
              </div>
            )}

            {/* Existing PR/MR info banner */}
            {existingPR && !isContextBlocked && (
              <div
                data-testid="code-review-pr-existing-banner"
                className="flex items-start gap-2 rounded-md border border-info/30 bg-info/10 px-3 py-2 text-caption text-info-foreground"
              >
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {t(($) => $.code_review.pr_existing_banner, {
                    kind,
                    ref: existingRef,
                  })}
                </span>
              </div>
            )}

            {/* Branch flow & remote push status */}
            {prContext.branch_name && (
              <div className="space-y-2 rounded-md border border-border/80 bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-micro">
                    <span className="text-muted-foreground">
                      {t(($) => $.code_review.pr_branch_flow_label)}:
                    </span>
                    <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-foreground">
                      <GitBranch className="size-3 text-muted-foreground" />
                      {prContext.branch_name}
                    </span>
                    <ArrowRight className="size-3 text-muted-foreground" />
                    <select
                      data-testid="code-review-pr-base-select"
                      aria-label={t(($) => $.code_review.pr_base_branch_aria)}
                      value={baseBranch}
                      disabled={isContextBlocked}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("baseBranch");
                        setBaseBranch(e.target.value);
                      }}
                      className="h-6 rounded border border-border bg-card px-2 font-mono text-micro text-foreground focus:border-brand focus:outline-none"
                    >
                      {branchOptions.map((branch) => (
                        <option key={branch} value={branch}>
                          {branch}
                        </option>
                      ))}
                    </select>
                  </div>

                  {prContext.branch_pushed ? (
                    <span
                      data-testid="code-review-pr-pushed-badge"
                      className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-micro font-medium text-success-foreground"
                    >
                      <CheckCircle2 className="size-3" />
                      {t(($) => $.code_review.pr_branch_pushed_badge)}
                    </span>
                  ) : (
                    <span
                      data-testid="code-review-pr-unpushed-badge"
                      className="inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-micro font-medium text-warning-foreground"
                    >
                      <Upload className="size-3" />
                      {t(($) => $.code_review.pr_branch_not_pushed_badge)}
                    </span>
                  )}
                </div>

                {prContext.can_push_from_daemon ? (
                  <label className="flex cursor-pointer items-start gap-2 text-caption text-foreground">
                    <input
                      type="checkbox"
                      data-testid="code-review-pr-push-checkbox"
                      checked={pushBranch}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("pushBranch");
                        setPushBranch(e.target.checked);
                      }}
                      className="mt-0.5 size-3.5 rounded border-border accent-brand"
                    />
                    <span>
                      {needsPush
                        ? t(($) => $.code_review.pr_push_before_create_label)
                        : t(($) => $.code_review.pr_push_before_update_label)}
                    </span>
                  </label>
                ) : needsPush ? (
                  <div
                    data-testid="code-review-pr-push-blocked"
                    className="flex items-start gap-1.5 rounded bg-warning/10 px-2.5 py-1.5 text-micro text-warning-foreground"
                  >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      {resolveReasonText(prContext.push_unavailable_reason)}
                    </span>
                  </div>
                ) : null}
              </div>
            )}

            {/* Title */}
            <div className="space-y-1">
              <label
                htmlFor="code-review-pr-title"
                className="text-label font-medium text-foreground"
              >
                {t(($) => $.code_review.pr_title_label)}
              </label>
              <input
                id="code-review-pr-title"
                data-testid="code-review-pr-title-input"
                type="text"
                value={title}
                disabled={isContextBlocked}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("title");
                  setTitle(e.target.value);
                  setSubmitError(null);
                }}
                placeholder={t(($) => $.code_review.pr_title_placeholder)}
                className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-caption text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
              />
            </div>

            {/* Body with review summary helper */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="code-review-pr-body"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.code_review.pr_body_label)}
                </label>
                {reviewSnippet && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="code-review-pr-insert-summary"
                    disabled={isContextBlocked || summaryAlreadyIncluded}
                    onClick={handleInsertReviewSummary}
                    className="h-6 gap-1 px-2 text-micro"
                  >
                    <Sparkles className="size-3" />
                    <span>
                      {summaryAlreadyIncluded
                        ? t(($) => $.code_review.pr_summary_already_included)
                        : t(($) => $.code_review.pr_insert_review_summary)}
                    </span>
                  </Button>
                )}
              </div>
              <textarea
                id="code-review-pr-body"
                data-testid="code-review-pr-body-input"
                rows={7}
                value={body}
                disabled={isContextBlocked}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("body");
                  setBody(e.target.value);
                  setSubmitError(null);
                }}
                placeholder={t(($) => $.code_review.pr_body_placeholder)}
                className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-caption text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
              />
            </div>

            {/* Draft toggle (create mode only) */}
            {!existingPR && !isContextBlocked && (
              <label className="flex cursor-pointer items-center gap-2 text-caption text-foreground">
                <input
                  type="checkbox"
                  data-testid="code-review-pr-draft-checkbox"
                  checked={draft}
                  onChange={(e) => {
                    dirtyFieldsRef.current.add("draft");
                    setDraft(e.target.checked);
                  }}
                  className="size-3.5 rounded border-border accent-brand"
                />
                <span>{t(($) => $.code_review.pr_draft_label)}</span>
              </label>
            )}

            {/* 409 pr_already_exists recovery banner */}
            {conflictAlreadyExists && (
              <div
                data-testid="code-review-pr-conflict-alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-caption text-warning-foreground"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {t(($) => $.code_review.pr_already_exists_hint, { kind })}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="code-review-pr-switch-update-retry"
                  disabled={!canSubmit}
                  onClick={() => void submitPR(true)}
                  className="shrink-0"
                >
                  {t(($) => $.code_review.pr_switch_to_update_retry)}
                </Button>
              </div>
            )}

            {/* Submit error banner */}
            {submitError && (
              <div
                data-testid="code-review-pr-submit-error"
                className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive-foreground"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Footer actions */}
            <div className="flex items-center justify-end gap-2 border-t border-border/70 pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={createOrUpdatePR.isPending}
              >
                {t(($) => $.code_review.pr_cancel)}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="code-review-pr-submit"
                disabled={!canSubmit}
                className="gap-1.5"
              >
                {createOrUpdatePR.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <GitPullRequest className="size-3.5" />
                )}
                <span>{submitLabel}</span>
              </Button>
            </div>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
