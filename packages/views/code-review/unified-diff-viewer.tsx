"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { FileCode2, FileWarning, MessageSquare, Plus } from "lucide-react";
import type {
  TaskCodeReviewComment,
  TaskCodeReviewCommentSide,
} from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import {
  buildSplitDiffRows,
  parseUnifiedDiff,
} from "./parse-unified-diff";
import {
  InlineCommentCard,
  InlineCommentComposer,
} from "./review-comment-thread";

export type DiffViewMode = "unified" | "split";

export interface InlineCommentCreateInput {
  side: TaskCodeReviewCommentSide;
  line_number: number;
  hunk_header: string;
  code_excerpt: string;
  content: string;
}

interface UnifiedDiffViewerProps {
  repoPath?: string;
  path: string;
  patch: string;
  isBinary: boolean;
  truncated: boolean;
  mode: DiffViewMode;
  isLoading?: boolean;
  interactive?: boolean;
  comments?: TaskCodeReviewComment[];
  currentUserId?: string;
  canModerateComments?: boolean;
  onCreateComment?: (input: InlineCommentCreateInput) => Promise<void>;
  onUpdateComment?: (
    commentId: string,
    data: { content?: string; status?: "open" | "resolved" },
  ) => Promise<void>;
  onDeleteComment?: (commentId: string) => Promise<void>;
}

interface ComposerTarget {
  side: TaskCodeReviewCommentSide;
  lineNumber: number;
  hunkHeader: string;
  codeExcerpt: string;
}

function anchorKey(side: TaskCodeReviewCommentSide, lineNumber: number): string {
  return `${side}:${lineNumber}`;
}

export function UnifiedDiffViewer({
  repoPath = "",
  path,
  patch,
  isBinary,
  truncated,
  mode,
  isLoading = false,
  interactive = false,
  comments = [],
  currentUserId,
  canModerateComments = false,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
}: UnifiedDiffViewerProps) {
  const { t } = useT("issues");
  const hunks = useMemo(() => parseUnifiedDiff(patch), [patch]);
  const [composerTarget, setComposerTarget] = useState<ComposerTarget | null>(
    null,
  );

  useEffect(() => {
    setComposerTarget(null);
  }, [repoPath, path]);

  const commentsByAnchor = useMemo(() => {
    const map = new Map<string, TaskCodeReviewComment[]>();
    for (const c of comments) {
      const key = anchorKey(c.side, c.line_number);
      const list = map.get(key);
      if (list) {
        list.push(c);
      } else {
        map.set(key, [c]);
      }
    }
    return map;
  }, [comments]);

  const renderedAnchors = useMemo(() => {
    const set = new Set<string>();
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if (line.oldLine !== null) {
          set.add(anchorKey("old", line.oldLine));
        }
        if (line.newLine !== null) {
          set.add(anchorKey("new", line.newLine));
        }
      }
    }
    return set;
  }, [hunks]);

  const unanchoredComments = useMemo(
    () =>
      comments.filter((c) => !renderedAnchors.has(anchorKey(c.side, c.line_number))),
    [comments, renderedAnchors],
  );

  const canComment = interactive && Boolean(onCreateComment);

  const handleSubmitNewComment = async (content: string) => {
    if (!composerTarget || !onCreateComment) return;
    await onCreateComment({
      side: composerTarget.side,
      line_number: composerTarget.lineNumber,
      hunk_header: composerTarget.hunkHeader,
      code_excerpt: composerTarget.codeExcerpt,
      content,
    });
    setComposerTarget(null);
  };

  const unanchoredStrip =
    unanchoredComments.length > 0 ? (
      <div
        data-testid="code-review-unanchored-comments"
        className="space-y-2 border-b border-border bg-muted/30 p-3 font-sans"
      >
        <div className="flex items-center gap-1.5 text-micro font-medium text-muted-foreground">
          <MessageSquare className="size-3.5" />
          <span>
            {t(($) => $.code_review.unanchored_comments_title, {
              count: unanchoredComments.length,
            })}
          </span>
        </div>
        {unanchoredComments.map((c) => (
          <InlineCommentCard
            key={c.id}
            comment={c}
            showLineBadge
            currentUserId={currentUserId}
            canModerate={canModerateComments}
            onUpdate={onUpdateComment}
            onDelete={onDeleteComment}
          />
        ))}
      </div>
    ) : null;

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
        {t(($) => $.code_review.loading_diff)}
      </div>
    );
  }

  if (isBinary) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        {unanchoredStrip}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <div className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground">
            <FileCode2 className="size-4" />
          </div>
          <p className="text-body font-medium text-foreground">
            {t(($) => $.code_review.binary_title)}
          </p>
          <p className="max-w-md text-caption text-muted-foreground">
            {t(($) => $.code_review.binary_desc, { path })}
          </p>
        </div>
      </div>
    );
  }

  if (truncated && !patch) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        {unanchoredStrip}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <div className="flex size-10 items-center justify-center rounded-lg bg-warning/15 text-warning-foreground">
            <FileWarning className="size-4" />
          </div>
          <p className="text-body font-medium text-foreground">
            {t(($) => $.code_review.truncated_title)}
          </p>
          <p className="max-w-md text-caption text-muted-foreground">
            {t(($) => $.code_review.truncated_desc, { path })}
          </p>
        </div>
      </div>
    );
  }

  if (hunks.length === 0) {
    return (
      <div className="flex flex-1 flex-col overflow-auto">
        {unanchoredStrip}
        <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
          {t(($) => $.code_review.no_text_diff)}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto font-mono text-caption leading-5">
      {unanchoredStrip}

      {hunks.map((hunk, hunkIdx) => (
        <div key={`${hunk.header}-${hunkIdx}`}>
          <div className="sticky top-0 z-10 border-y border-border/70 bg-info/10 px-3 py-1 text-micro text-info-foreground first:border-t-0">
            {hunk.header}
          </div>
          {mode === "unified" ? (
            <table className="w-full table-fixed border-collapse">
              <tbody>
                {hunk.lines.map((line, lineIdx) => {
                  const isAdd = line.kind === "add";
                  const isDel = line.kind === "remove";
                  const primarySide: TaskCodeReviewCommentSide = isDel
                    ? "old"
                    : "new";
                  const primaryLine = isDel ? line.oldLine : line.newLine;
                  const rowComments: TaskCodeReviewComment[] = [];
                  if (line.oldLine !== null && isDel) {
                    rowComments.push(
                      ...(commentsByAnchor.get(anchorKey("old", line.oldLine)) ?? []),
                    );
                  } else if (line.newLine !== null && isAdd) {
                    rowComments.push(
                      ...(commentsByAnchor.get(anchorKey("new", line.newLine)) ?? []),
                    );
                  } else {
                    if (line.oldLine !== null) {
                      rowComments.push(
                        ...(commentsByAnchor.get(anchorKey("old", line.oldLine)) ?? []),
                      );
                    }
                    if (line.newLine !== null) {
                      rowComments.push(
                        ...(commentsByAnchor.get(anchorKey("new", line.newLine)) ?? []),
                      );
                    }
                  }
                  const isComposingHere =
                    composerTarget !== null &&
                    primaryLine !== null &&
                    composerTarget.side === primarySide &&
                    composerTarget.lineNumber === primaryLine;
                  const showThread = rowComments.length > 0 || isComposingHere;

                  return (
                    <Fragment key={lineIdx}>
                      <tr
                        data-diff-kind={line.kind}
                        className={cn(
                          "group",
                          isAdd && "bg-success/10",
                          isDel && "bg-destructive/10",
                        )}
                      >
                        <td
                          className={cn(
                            "w-11 select-none border-r border-border/50 px-2 text-right text-micro tabular-nums text-faint-foreground",
                            isAdd && "bg-success/15 text-success-foreground",
                            isDel && "bg-destructive/15 text-destructive-foreground",
                          )}
                        >
                          {line.oldLine ?? ""}
                        </td>
                        <td
                          className={cn(
                            "relative w-11 select-none border-r border-border/50 px-2 text-right text-micro tabular-nums text-faint-foreground",
                            isAdd && "bg-success/15 text-success-foreground",
                            isDel && "bg-destructive/15 text-destructive-foreground",
                          )}
                        >
                          {line.newLine ?? ""}
                          {canComment && primaryLine !== null && (
                            <button
                              type="button"
                              aria-label={t(($) => $.code_review.add_line_comment_aria, {
                                line: primaryLine,
                              })}
                              onClick={() =>
                                setComposerTarget({
                                  side: primarySide,
                                  lineNumber: primaryLine,
                                  hunkHeader: hunk.header,
                                  codeExcerpt: line.text,
                                })
                              }
                              className="absolute left-0.5 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded bg-brand text-brand-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                            >
                              <Plus className="size-3" />
                            </button>
                          )}
                        </td>
                        <td
                          className={cn(
                            "w-5 select-none text-center font-semibold",
                            isAdd && "text-success-foreground",
                            isDel && "text-destructive-foreground",
                          )}
                        >
                          {isAdd ? "+" : isDel ? "-" : " "}
                        </td>
                        <td className="whitespace-pre-wrap break-words px-2 py-0 text-foreground">
                          {line.text || " "}
                        </td>
                      </tr>
                      {showThread && (
                        <tr data-testid="diff-inline-thread">
                          <td
                            colSpan={4}
                            className="border-y border-border/70 bg-muted/30 px-4 py-2.5"
                          >
                            <div className="max-w-3xl space-y-2">
                              {rowComments.map((c) => (
                                <InlineCommentCard
                                  key={c.id}
                                  comment={c}
                                  currentUserId={currentUserId}
                                  canModerate={canModerateComments}
                                  onUpdate={onUpdateComment}
                                  onDelete={onDeleteComment}
                                />
                              ))}
                              {isComposingHere && composerTarget && (
                                <InlineCommentComposer
                                  lineLabel={
                                    composerTarget.side === "old"
                                      ? t(($) => $.code_review.comment_old_line_label, {
                                          line: composerTarget.lineNumber,
                                        })
                                      : t(($) => $.code_review.comment_line_label, {
                                          line: composerTarget.lineNumber,
                                        })
                                  }
                                  onSubmit={handleSubmitNewComment}
                                  onCancel={() => setComposerTarget(null)}
                                />
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-10" />
                <col className="w-5" />
                <col className="w-[calc(50%-3.75rem)]" />
                <col className="w-10" />
                <col className="w-5" />
                <col className="w-[calc(50%-3.75rem)]" />
              </colgroup>
              <tbody>
                {buildSplitDiffRows(hunk.lines).map((row, rowIdx) => {
                  const leftDel = row.left?.kind === "remove";
                  const rightAdd = row.right?.kind === "add";
                  const leftLine = row.left?.oldLine ?? null;
                  const rightLine = row.right?.newLine ?? null;

                  const rowComments: TaskCodeReviewComment[] = [];
                  if (leftLine !== null) {
                    rowComments.push(
                      ...(commentsByAnchor.get(anchorKey("old", leftLine)) ?? []),
                    );
                  }
                  if (rightLine !== null) {
                    rowComments.push(
                      ...(commentsByAnchor.get(anchorKey("new", rightLine)) ?? []),
                    );
                  }

                  const isComposingLeft =
                    composerTarget !== null &&
                    leftLine !== null &&
                    composerTarget.side === "old" &&
                    composerTarget.lineNumber === leftLine;
                  const isComposingRight =
                    composerTarget !== null &&
                    rightLine !== null &&
                    composerTarget.side === "new" &&
                    composerTarget.lineNumber === rightLine;
                  const isComposingHere = isComposingLeft || isComposingRight;
                  const showThread = rowComments.length > 0 || isComposingHere;

                  return (
                    <Fragment key={rowIdx}>
                      <tr className="group">
                        <td
                          className={cn(
                            "relative select-none border-r border-border/50 px-1.5 text-right text-micro tabular-nums text-faint-foreground",
                            !row.left && "bg-muted/30",
                            leftDel && "bg-destructive/15 text-destructive-foreground",
                          )}
                        >
                          {leftLine ?? ""}
                          {canComment && leftLine !== null && (
                            <button
                              type="button"
                              aria-label={t(($) => $.code_review.add_line_comment_aria, {
                                line: leftLine,
                              })}
                              onClick={() =>
                                setComposerTarget({
                                  side: "old",
                                  lineNumber: leftLine,
                                  hunkHeader: hunk.header,
                                  codeExcerpt: row.left?.text ?? "",
                                })
                              }
                              className="absolute left-0.5 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded bg-brand text-brand-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                            >
                              <Plus className="size-3" />
                            </button>
                          )}
                        </td>
                        <td
                          className={cn(
                            "select-none text-center font-semibold",
                            !row.left && "bg-muted/30",
                            leftDel && "bg-destructive/10 text-destructive-foreground",
                          )}
                        >
                          {leftDel ? "-" : ""}
                        </td>
                        <td
                          className={cn(
                            "whitespace-pre-wrap break-words border-r border-border px-2 text-foreground",
                            !row.left && "bg-muted/30",
                            leftDel && "bg-destructive/10",
                          )}
                        >
                          {row.left ? row.left.text || " " : ""}
                        </td>
                        <td
                          className={cn(
                            "relative select-none border-r border-border/50 px-1.5 text-right text-micro tabular-nums text-faint-foreground",
                            !row.right && "bg-muted/30",
                            rightAdd && "bg-success/15 text-success-foreground",
                          )}
                        >
                          {rightLine ?? ""}
                          {canComment && rightLine !== null && (
                            <button
                              type="button"
                              aria-label={t(($) => $.code_review.add_line_comment_aria, {
                                line: rightLine,
                              })}
                              onClick={() =>
                                setComposerTarget({
                                  side: "new",
                                  lineNumber: rightLine,
                                  hunkHeader: hunk.header,
                                  codeExcerpt: row.right?.text ?? "",
                                })
                              }
                              className="absolute left-0.5 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded bg-brand text-brand-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                            >
                              <Plus className="size-3" />
                            </button>
                          )}
                        </td>
                        <td
                          className={cn(
                            "select-none text-center font-semibold",
                            !row.right && "bg-muted/30",
                            rightAdd && "bg-success/10 text-success-foreground",
                          )}
                        >
                          {rightAdd ? "+" : ""}
                        </td>
                        <td
                          className={cn(
                            "whitespace-pre-wrap break-words px-2 text-foreground",
                            !row.right && "bg-muted/30",
                            rightAdd && "bg-success/10",
                          )}
                        >
                          {row.right ? row.right.text || " " : ""}
                        </td>
                      </tr>
                      {showThread && (
                        <tr data-testid="diff-inline-thread">
                          <td
                            colSpan={6}
                            className="border-y border-border/70 bg-muted/30 px-4 py-2.5"
                          >
                            <div className="max-w-3xl space-y-2">
                              {rowComments.map((c) => (
                                <InlineCommentCard
                                  key={c.id}
                                  comment={c}
                                  showLineBadge
                                  currentUserId={currentUserId}
                                  canModerate={canModerateComments}
                                  onUpdate={onUpdateComment}
                                  onDelete={onDeleteComment}
                                />
                              ))}
                              {isComposingHere && composerTarget && (
                                <InlineCommentComposer
                                  lineLabel={
                                    composerTarget.side === "old"
                                      ? t(($) => $.code_review.comment_old_line_label, {
                                          line: composerTarget.lineNumber,
                                        })
                                      : t(($) => $.code_review.comment_line_label, {
                                          line: composerTarget.lineNumber,
                                        })
                                  }
                                  onSubmit={handleSubmitNewComment}
                                  onCancel={() => setComposerTarget(null)}
                                />
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}
