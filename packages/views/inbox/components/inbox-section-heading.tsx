"use client";

import type { Ref } from "react";
import { ChevronDown, ChevronRight, Pin } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";

export const INBOX_SECTION_ORDER = ["pinned", "action_required", "waiting", "other"] as const;
export type InboxSection = (typeof INBOX_SECTION_ORDER)[number];

export function InboxSectionHeading({ ref, source, section, label, count, collapsed, onCollapsedChange }: {
  ref?: Ref<HTMLButtonElement>;
  source: "workspace" | "collaboration";
  section: InboxSection;
  label: string;
  count: number;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}) {
  const actionable = section === "action_required" || section === "waiting";
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <button
      ref={ref}
      type="button"
      data-inbox-group={source === "workspace" ? section : undefined}
      data-collaboration-group={source === "collaboration" ? section : undefined}
      aria-expanded={!collapsed}
      aria-label={`${label} ${count}`}
      onClick={() => onCollapsedChange(!collapsed)}
      className={cn(
        "flex w-full items-center rounded px-2 text-left text-label outline-none hover:bg-surface-hover focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11",
        actionable ? "h-9 gap-2 text-foreground" : "h-8 gap-1.5 text-muted-foreground hover:text-foreground",
      )}
    >
      {section === "pinned" && <Pin aria-hidden="true" className="size-3 shrink-0 -rotate-45 fill-current" />}
      {actionable && <span className={cn("size-1.5 rounded-full", section === "action_required" ? "bg-destructive" : "bg-brand")} />}
      <span className={cn("truncate", actionable && "font-medium")}>{label}</span>
      <span className={cn("text-caption tabular-nums", section === "action_required" && "text-destructive", section === "waiting" && "text-brand")}>{count}</span>
      <Chevron aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}
