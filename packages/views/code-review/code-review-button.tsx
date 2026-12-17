"use client";

import { useState } from "react";
import { FileDiff } from "lucide-react";
import type { AgentTask } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { TaskCodeReviewDialog } from "./task-code-review-dialog";

interface CodeReviewButtonProps {
  task: AgentTask;
  workspaceId?: string;
  compact?: boolean;
  className?: string;
}

export function CodeReviewButton({
  task,
  workspaceId,
  compact = false,
  className,
}: CodeReviewButtonProps) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={t(($) => $.code_review.open_button_tooltip)}
        aria-label={t(($) => $.code_review.open_button_label)}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background font-medium text-muted-foreground transition-colors hover:border-info/40 hover:bg-info/10 hover:text-info-foreground",
          compact ? "px-1.5 py-0.5 text-micro" : "px-2 py-1 text-caption",
          className,
        )}
      >
        <FileDiff className="size-3 shrink-0" />
        <span>{t(($) => $.code_review.open_button_label)}</span>
      </button>
      {open && (
        <TaskCodeReviewDialog
          task={task}
          workspaceId={workspaceId}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}
