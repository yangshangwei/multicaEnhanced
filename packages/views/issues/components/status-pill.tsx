import { statusCategoryOfKey } from "@multica/core/issues";
import type { IssueStatus, IssueStatusCategory } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { StatusIcon } from "./status-icon";

const STATUS_PILL_CLASSES: Record<IssueStatusCategory, string> = {
  backlog: "bg-muted text-muted-foreground",
  todo: "bg-muted text-muted-foreground",
  in_progress: "bg-warning/10 text-warning-foreground",
  in_review: "bg-success/10 text-success-foreground",
  done: "bg-info/10 text-info-foreground",
  blocked: "bg-destructive/10 text-destructive-foreground",
  cancelled: "bg-muted text-muted-foreground",
};

/** Shared semantic pill classes for status chips across notification lists. */
export function statusPillClassName(
  status: IssueStatus | string,
  category?: IssueStatusCategory,
  color?: string | null,
  className?: string,
): string {
  const resolvedCategory = category ?? statusCategoryOfKey(status);
  return cn(
    "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-micro font-medium leading-none",
    color ? "bg-muted/70" : STATUS_PILL_CLASSES[resolvedCategory],
    className,
  );
}

/** Compact semantic-colored status pill shared across notification lists. */
export function StatusPill({
  status,
  label,
  category: categoryProp,
  color,
  className,
}: {
  status: IssueStatus | string;
  label: string;
  category?: IssueStatusCategory;
  color?: string | null;
  className?: string;
}) {
  const category = categoryProp ?? statusCategoryOfKey(status);
  return (
    <span
      title={label}
      data-status-category={category}
      style={color ? { color } : undefined}
      className={statusPillClassName(status, category, color, className)}
    >
      <StatusIcon
        status={status}
        category={category}
        color={color}
        inheritColor={!color}
        className="h-3 w-3 shrink-0"
      />
      <span>{label}</span>
    </span>
  );
}
