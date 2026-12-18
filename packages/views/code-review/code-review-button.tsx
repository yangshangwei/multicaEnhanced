"use client";

import { useState } from "react";
import { FileDiff } from "lucide-react";
import type { AgentTask } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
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
      <Button
        type="button"
        variant="outline"
        size={compact ? "sm" : "default"}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={t(($) => $.code_review.open_button_tooltip)}
        aria-label={t(($) => $.code_review.open_button_label)}
        className={cn(
          "text-muted-foreground hover:border-info/40 hover:bg-info/10 hover:text-info-foreground",
          compact ? "h-7 gap-1 px-2 text-micro" : "gap-1.5",
          className,
        )}
      >
        <FileDiff className={compact ? "size-3" : "size-3.5"} />
        <span>{t(($) => $.code_review.open_button_label)}</span>
      </Button>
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
