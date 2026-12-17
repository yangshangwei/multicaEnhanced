"use client";

import { useMemo } from "react";
import { FileCode2, FileWarning } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import {
  buildSplitDiffRows,
  parseUnifiedDiff,
} from "./parse-unified-diff";

export type DiffViewMode = "unified" | "split";

interface UnifiedDiffViewerProps {
  path: string;
  patch: string;
  isBinary: boolean;
  truncated: boolean;
  mode: DiffViewMode;
  isLoading?: boolean;
}

export function UnifiedDiffViewer({
  path,
  patch,
  isBinary,
  truncated,
  mode,
  isLoading = false,
}: UnifiedDiffViewerProps) {
  const { t } = useT("issues");
  const hunks = useMemo(() => parseUnifiedDiff(patch), [patch]);

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
        {t(($) => $.code_review.loading_diff)}
      </div>
    );
  }

  if (isBinary) {
    return (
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
    );
  }

  if (truncated && !patch) {
    return (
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
    );
  }

  if (hunks.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
        {t(($) => $.code_review.no_text_diff)}
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto font-mono text-caption leading-5">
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
                  return (
                    <tr
                      key={lineIdx}
                      data-diff-kind={line.kind}
                      className={cn(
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
                          "w-11 select-none border-r border-border/50 px-2 text-right text-micro tabular-nums text-faint-foreground",
                          isAdd && "bg-success/15 text-success-foreground",
                          isDel && "bg-destructive/15 text-destructive-foreground",
                        )}
                      >
                        {line.newLine ?? ""}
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
                  return (
                    <tr key={rowIdx}>
                      <td
                        className={cn(
                          "select-none border-r border-border/50 px-1.5 text-right text-micro tabular-nums text-faint-foreground",
                          !row.left && "bg-muted/30",
                          leftDel && "bg-destructive/15 text-destructive-foreground",
                        )}
                      >
                        {row.left?.oldLine ?? ""}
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
                          "select-none border-r border-border/50 px-1.5 text-right text-micro tabular-nums text-faint-foreground",
                          !row.right && "bg-muted/30",
                          rightAdd && "bg-success/15 text-success-foreground",
                        )}
                      >
                        {row.right?.newLine ?? ""}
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
