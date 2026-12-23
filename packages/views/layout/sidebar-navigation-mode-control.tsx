"use client";

import { Check, PanelLeft } from "lucide-react";
import type { SidebarNavigationMode } from "@multica/core/navigation";
import { Button } from "@multica/ui/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

export function SidebarNavigationModeControl({ mode, onModeChange, disabled = false, compact = false }: {
  mode: SidebarNavigationMode;
  onModeChange: (mode: SidebarNavigationMode) => void;
  disabled?: boolean;
  /** Icon rail presentation; independent of the content mode. */
  compact?: boolean;
}) {
  const { t } = useT("layout");
  const label = t(($) => $.navigation.mode);
  const modes = [{ value: "simple", label: t(($) => $.navigation.simple) }, { value: "full", label: t(($) => $.navigation.full) }] as const;
  if (compact) return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon" disabled={disabled} aria-label={label} title={label} className="[@media(any-pointer:coarse)]:size-11"><PanelLeft aria-hidden /></Button>} />
    <DropdownMenuContent side="right" align="end"><DropdownMenuRadioGroup value={mode} onValueChange={(value) => { if (value === "simple" || value === "full") onModeChange(value); }}>
      {modes.map((item) => <DropdownMenuRadioItem key={item.value} value={item.value} className="min-h-8 [@media(any-pointer:coarse)]:min-h-11">{item.label}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup></DropdownMenuContent>
  </DropdownMenu>;
  return (
    <div
      role="group"
      aria-label={label}
      className="grid min-w-0 grid-cols-2 gap-0.5 rounded-lg border border-surface-border bg-input-fill/75 p-0.5 dark:bg-app-shell"
    >
      {modes.map((item) => {
        const active = mode === item.value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            data-active={active ? "" : undefined}
            disabled={disabled}
            onClick={() => onModeChange(item.value)}
            className={cn(
              "inline-flex h-7 min-w-20 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3 text-label whitespace-nowrap transition-[color,background-color,border-color,box-shadow] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11",
              active
                ? "border-surface-border bg-surface font-semibold text-foreground shadow-sm hover:bg-surface hover:text-foreground dark:border-input-fill dark:bg-surface-selected dark:text-foreground dark:hover:bg-surface-selected"
                : "border-transparent font-normal text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? <Check aria-hidden className="size-3.5 shrink-0 text-brand" /> : null}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
