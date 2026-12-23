"use client";

import { useId, type ComponentProps, type ReactElement } from "react";
import type { SidebarEntryId } from "@multica/core/navigation";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@multica/ui/components/ui/sheet";
import { useT } from "../i18n";
import type { SidebarEntryAvailability } from "./sidebar-navigation-model";

export interface SidebarNavigationEditorEntry {
  id: SidebarEntryId;
  label: string;
  availability: SidebarEntryAvailability;
}
interface SidebarNavigationEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly SidebarNavigationEditorEntry[];
  pinnedEntryIds: readonly SidebarEntryId[];
  onPinnedEntryIdsChange: (ids: readonly SidebarEntryId[]) => void;
  onReset: () => void;
  disabled?: boolean;
  trigger?: ReactElement;
  finalFocus?: ComponentProps<typeof SheetContent>["finalFocus"];
}

export function SidebarNavigationEditor({ open, onOpenChange, entries, pinnedEntryIds, onPinnedEntryIdsChange, onReset, disabled, trigger, finalFocus }: SidebarNavigationEditorProps) {
  const { t } = useT("layout");
  const id = useId();
  return <Sheet open={open} onOpenChange={onOpenChange}>
    {trigger && <SheetTrigger render={trigger} />}
    <SheetContent className="w-full! max-w-sm! gap-0" finalFocus={finalFocus} showCloseButton={false} showMaximizeButton={false}>
      <SheetHeader>
        <div className="flex items-center justify-between gap-2"><SheetTitle>{t(($) => $.navigation.edit)}</SheetTitle><SheetClose render={<Button variant="ghost" size="sm" className="min-h-11" />}>{t(($) => $.navigation.close)}</SheetClose></div>
        <SheetDescription>{t(($) => $.navigation.description)}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
        {entries.map((entry) => {
          const required = entry.id === "myIssues";
          const checked = pinnedEntryIds.includes(entry.id);
          const hint = required ? t(($) => $.navigation.required) : entry.availability === "unknown" ? t(($) => $.navigation.unknown) : entry.availability === "unavailable" ? t(($) => $.navigation.unavailable) : null;
          return <label key={entry.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-hover">
            <Checkbox aria-labelledby={`${id}-${entry.id}-label`} aria-describedby={hint ? `${id}-${entry.id}` : undefined} checked={checked} disabled={disabled || required} onCheckedChange={(next) => onPinnedEntryIdsChange(next ? [...pinnedEntryIds, entry.id] : pinnedEntryIds.filter((item) => item !== entry.id))} />
            <span className="min-w-0 text-body"><span id={`${id}-${entry.id}-label`}>{entry.label}</span>{hint && <span id={`${id}-${entry.id}`} className="block text-caption text-muted-foreground">{hint}</span>}</span>
          </label>;
        })}
      </div>
      <SheetFooter><Button variant="outline" className="min-h-11" disabled={disabled} onClick={onReset}>{t(($) => $.navigation.reset)}</Button></SheetFooter>
    </SheetContent>
  </Sheet>;
}
