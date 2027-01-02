"use client";

import type { ReactNode } from "react";
import { Copy, Link2 } from "lucide-react";
import { toast } from "sonner";
import type { CollaborationComment } from "@multica/core/collaboration";
import { accountPath, paths, useCurrentWorkspace, useWorkspaceScope } from "@multica/core/paths";
import type { ChatMessage, SourceCodeKind, TimelineEntry } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { copyText } from "@multica/ui/lib/clipboard";
import { useT } from "../i18n";
import { buildSourceAbsoluteUrl, formatSourcePathRef } from "../source-code/source-link";
import { SelectionSource } from "./selection-source";

function safeAccountLocator(input: Parameters<typeof accountPath>[0]): string | undefined {
  try {
    return accountPath(input);
  } catch {
    return undefined;
  }
}

export function IssueDescriptionSelectionSource({ issueId, issueIdentifier, canCapture, children }: {
  issueId: string;
  issueIdentifier?: string;
  canCapture: () => boolean;
  children: (actions: ReactNode) => ReactNode;
}) {
  const workspace = useCurrentWorkspace();
  const { t } = useT("selection-actions");
  return <SelectionSource workspaceId={workspace?.id ?? null} inlineActions canCapture={canCapture} source={workspace ? {
    source: { kind: "issue_description", issueId },
    label: issueIdentifier ? `${t(($) => $.source.description)} · ${issueIdentifier}` : t(($) => $.source.description),
    locatorPath: `${paths.workspace(workspace.slug).issueDetail(issueId)}#description`,
    visibility: "workspace",
  } : null}>{children}</SelectionSource>;
}

export function CommentSelectionSource({ issueId, issueIdentifier, entry, children }: { issueId: string; issueIdentifier?: string; entry: TimelineEntry; children: ReactNode }) {
  const workspace = useCurrentWorkspace();
  const { t } = useT("selection-actions");
  const eligible = entry.type === "comment" && (entry.comment_type ?? "comment") === "comment";
  return <SelectionSource workspaceId={workspace?.id ?? null} source={workspace && eligible ? {
    source: { kind: "issue_comment", issueId, commentId: entry.id },
    label: issueIdentifier ? `${t(($) => $.source.comment)} · ${issueIdentifier}` : t(($) => $.source.comment),
    locatorPath: `${paths.workspace(workspace.slug).issueDetail(issueId)}#comment-${encodeURIComponent(entry.id)}`,
    visibility: "workspace",
  } : null}>{children}</SelectionSource>;
}

/** The same wrapper remains mounted as streamed content becomes a saved reply. */
export function ChatReplySelectionSource({ message, sessionTitle, children }: { message?: ChatMessage; sessionTitle?: string; children: ReactNode }) {
  const workspace = useCurrentWorkspace();
  const { t } = useT("selection-actions");
  const eligible = message?.role === "assistant" && !message.failure_reason && message.message_kind !== "no_response";
  return <SelectionSource workspaceId={workspace?.id ?? null} source={workspace && message && eligible ? {
    source: { kind: "chat_reply", sessionId: message.chat_session_id, messageId: message.id },
    label: sessionTitle ? `${t(($) => $.source.reply)} · ${sessionTitle}` : t(($) => $.source.reply),
    locatorPath: paths.workspace(workspace.slug).chatSession(message.chat_session_id),
    visibility: "private_chat",
  } : null}>{children}</SelectionSource>;
}

export function CollaborationDescriptionSelectionSource({ issueId, issueTitle, children }: {
  issueId: string;
  issueTitle?: string;
  children: ReactNode;
}) {
  const workspace = useWorkspaceScope();
  const { t } = useT("selection-actions");
  const baseLabel = t(($) => $.source.collaboration_description);
  return <SelectionSource workspaceId={workspace?.id ?? null} source={workspace ? {
    source: { kind: "collaboration_description", issueId },
    label: issueTitle ? `${baseLabel} · ${issueTitle}` : baseLabel,
    locatorPath: safeAccountLocator({ view: "participating", issueId, anchor: "description" }),
    visibility: "collaboration",
  } : null}>{children}</SelectionSource>;
}

export function CollaborationCommentSelectionSource({ issueId, issueTitle, comment, omitted = false, children }: {
  issueId: string;
  issueTitle?: string;
  comment: CollaborationComment;
  omitted?: boolean;
  children: ReactNode;
}) {
  const workspace = useWorkspaceScope();
  const { t } = useT("selection-actions");
  const eligible = comment.deleted_at === null && !omitted;
  const baseLabel = t(($) => $.source.collaboration_comment);
  return <SelectionSource workspaceId={workspace?.id ?? null} source={workspace && eligible ? {
    source: { kind: "collaboration_comment", issueId, commentId: comment.id },
    label: issueTitle ? `${baseLabel} · ${issueTitle}` : baseLabel,
    locatorPath: safeAccountLocator({ view: "participating", issueId, commentId: comment.id }),
    visibility: "collaboration",
  } : null}>{children}</SelectionSource>;
}

export function CollaborationDeliverySelectionSource({ issueId, issueTitle, submissionId, children }: {
  issueId: string;
  issueTitle?: string;
  submissionId: string;
  children: ReactNode;
}) {
  const workspace = useWorkspaceScope();
  const { t } = useT("selection-actions");
  const baseLabel = t(($) => $.source.collaboration_delivery);
  return <SelectionSource workspaceId={workspace?.id ?? null} source={workspace ? {
    source: { kind: "collaboration_delivery", issueId, submissionId },
    label: issueTitle ? `${baseLabel} · ${issueTitle}` : baseLabel,
    locatorPath: safeAccountLocator({ view: "participating", issueId, submissionId }),
    visibility: "collaboration",
  } : null}>{children}</SelectionSource>;
}

/** Compute 1-based inclusive line numbers for a DOM Range inside a single preformatted code block. */
export function computeCodeSelectionLineRange(
  container: HTMLElement,
  range: Range,
): { startLine: number; endLine: number } | null {
  try {
    const startPrefix = container.ownerDocument.createRange();
    startPrefix.selectNodeContents(container);
    startPrefix.setEnd(range.startContainer, range.startOffset);
    const startText = startPrefix.toString();
    const startLine = (startText.match(/\n/g)?.length ?? 0) + 1;

    const endPrefix = container.ownerDocument.createRange();
    endPrefix.selectNodeContents(container);
    endPrefix.setEnd(range.endContainer, range.endOffset);
    let endText = endPrefix.toString();
    // If the user dragged across a trailing newline at the start of the next line,
    // keep endLine anchored to the last actually selected line.
    if (endText.length > startText.length && endText.endsWith("\n")) {
      endText = endText.slice(0, -1);
    }
    const endLine = Math.max(startLine, (endText.match(/\n/g)?.length ?? 0) + 1);
    return { startLine, endLine };
  } catch {
    return null;
  }
}

export function SourceCodeSelectionSource({
  projectId,
  resourceId,
  sourceKind,
  path,
  subRepoPath,
  refName,
  className,
  children,
}: {
  projectId: string;
  resourceId: string;
  sourceKind: SourceCodeKind;
  path: string;
  subRepoPath?: string;
  refName?: string;
  className?: string;
  children: ReactNode;
}) {
  const workspace = useCurrentWorkspace();
  const { t } = useT("selection-actions");
  const baseSource = workspace && path
    ? {
        source: {
          kind: "source_code" as const,
          projectId,
          resourceId,
          sourceKind,
          path,
          ...(subRepoPath ? { subRepoPath } : {}),
          ...(refName ? { ref: refName } : {}),
        },
        label: `${t(($) => $.source.source_code)} · ${path}`,
        locatorPath: paths.workspace(workspace.slug).projectCode(projectId, {
          resourceId,
          subRepo: subRepoPath,
          path,
          ref: refName,
        }),
        visibility: "workspace" as const,
      }
    : null;

  return (
    <SelectionSource
      workspaceId={workspace?.id ?? null}
      className={className}
      source={baseSource}
      resolveMetadata={({ range, root }) => {
        if (!workspace || !path) return null;
        const codeNode = root.querySelector("code") ?? root;
        const lines = computeCodeSelectionLineRange(codeNode, range);
        const lineSuffix = lines
          ? lines.endLine > lines.startLine
            ? `:L${lines.startLine}-L${lines.endLine}`
            : `:L${lines.startLine}`
          : "";
        return {
          source: {
            kind: "source_code",
            projectId,
            resourceId,
            sourceKind,
            path,
            ...(subRepoPath ? { subRepoPath } : {}),
            ...(refName ? { ref: refName } : {}),
            ...(lines ? { startLine: lines.startLine, endLine: lines.endLine } : {}),
          },
          label: `${t(($) => $.source.source_code)} · ${path}${lineSuffix}`,
          locatorPath: paths.workspace(workspace.slug).projectCode(projectId, {
            resourceId,
            subRepo: subRepoPath,
            path,
            ref: refName,
            line: lines?.startLine,
            endLine: lines?.endLine,
          }),
          visibility: "workspace",
        };
      }}
      renderExtraActions={({ excerpt, close }) => {
        const src = excerpt.source.kind === "source_code" ? excerpt.source : null;
        const pathRef = formatSourcePathRef(
          path,
          src?.startLine ? { start: src.startLine, end: src.endLine } : null,
          subRepoPath,
        );
        const directUrl = excerpt.locatorPath
          ? buildSourceAbsoluteUrl(excerpt.locatorPath)
          : null;

        async function handleCopy(text: string) {
          if (await copyText(text)) {
            toast.success(t(($) => $.menu.copied));
            close();
          } else {
            toast.error(t(($) => $.menu.copy_failed));
          }
        }

        return (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void handleCopy(pathRef)}
            >
              <Copy aria-hidden className="size-3.5" />
              {t(($) => $.menu.copy_path_ref)}
            </Button>
            {directUrl && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void handleCopy(directUrl)}
              >
                <Link2 aria-hidden className="size-3.5" />
                {t(($) => $.menu.copy_link)}
              </Button>
            )}
          </>
        );
      }}
    >
      {children}
    </SelectionSource>
  );
}
