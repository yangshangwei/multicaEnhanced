"use client";

import { useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from "react";
import { Bookmark } from "lucide-react";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@multica/ui/components/ui/sheet";
import { AppLink } from "../navigation";
import { useT } from "../i18n";

export interface SidebarNavigationPanelEntry {
  id: string;
  label: string;
  group: string;
  href?: string;
  onSelect?: () => void;
  active?: boolean;
  disabled?: boolean;
  description?: string;
  keywords?: readonly string[];
  icon?: ReactNode;
  pin?: {
    pinned: boolean;
    disabled?: boolean;
    disabledReason?: string;
    onToggle: () => void;
  };
}

interface SidebarNavigationPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly SidebarNavigationPanelEntry[];
  compact?: boolean;
  trigger?: ReactElement;
  anchor?: RefObject<HTMLElement | null>;
  title?: string;
  notice?: ReactNode;
  finalFocus?: ComponentProps<typeof SheetContent>["finalFocus"];
}

export function SidebarNavigationPanel({ open, onOpenChange, entries, compact = false, trigger, anchor, title, notice, finalFocus }: SidebarNavigationPanelProps) {
  const { t } = useT("layout");
  const inputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const visible = entries.filter((entry) => [entry.label, ...(entry.keywords ?? [])].some((text) => text.toLocaleLowerCase().includes(query)));
  const groups = [...new Set(visible.map((entry) => entry.group))];
  const heading = title ?? t(($) => $.navigation.more);
  const changeOpen = (next: boolean) => { if (!next) setSearch(""); onOpenChange(next); };
  const body = <>
    {notice}
    <Input ref={inputRef} aria-label={t(($) => $.navigation.search)} placeholder={t(($) => $.navigation.search)} value={search} onChange={(event) => setSearch(event.target.value)} className="shrink-0" />
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {groups.map((group) => <section key={group} aria-label={group} className="mb-3 last:mb-0">
        <h3 className="px-2 py-1 text-label font-medium text-muted-foreground">{group}</h3>
        <ul className="space-y-0.5">
          {visible.filter((entry) => entry.group === group).map((entry) => {
            const className = "flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-body focus-visible:outline-2 focus-visible:outline-ring max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11 " + (entry.active ? "bg-surface-selected font-medium text-surface-selected-foreground hover:bg-surface-selected" : "text-muted-foreground hover:bg-surface-hover hover:text-foreground");
            const content = <>{entry.icon}<span className="min-w-0 flex-1 break-words">{entry.label}{entry.description && <span className="block text-caption font-normal text-muted-foreground">{entry.description}</span>}</span></>;
            const pinLabel = entry.pin?.disabledReason
              ? `${entry.label}: ${entry.pin.disabledReason}`
              : entry.pin?.pinned
                ? t(($) => $.navigation.unpin, { name: entry.label })
                : t(($) => $.navigation.pin, { name: entry.label });
            return <li key={entry.id} className="flex items-center gap-1">{entry.href && !entry.disabled
              ? <AppLink href={entry.href} aria-current={entry.active ? "page" : undefined} className={className} onClick={() => changeOpen(false)} onAuxClick={() => changeOpen(false)}>{content}</AppLink>
              : <button type="button" className={className + " disabled:cursor-not-allowed disabled:opacity-50"} disabled={entry.disabled} aria-current={entry.active ? "page" : undefined} onClick={() => { changeOpen(false); entry.onSelect?.(); }}>{content}</button>}
              {entry.pin && <span title={pinLabel} className="shrink-0"><Button type="button" variant="ghost" size="icon" aria-label={pinLabel}
                aria-pressed={entry.pin.pinned} disabled={entry.pin.disabled} onClick={entry.pin.onToggle}
                className="size-9 text-muted-foreground aria-pressed:text-foreground max-lg:size-11 [@media(any-pointer:coarse)]:size-11">
                <Bookmark aria-hidden className={entry.pin.pinned ? "fill-current" : undefined} />
              </Button></span>}
            </li>;
          })}
        </ul>
      </section>)}
      {visible.length === 0 && <p role="status" className="px-2 py-6 text-body text-muted-foreground">{t(($) => $.navigation.no_results)}</p>}
    </div>
  </>;
  if (compact) return <Sheet open={open} onOpenChange={changeOpen}>
    {trigger && <SheetTrigger render={trigger} />}
    <SheetContent className="w-full! max-w-sm! gap-3 p-4" initialFocus={inputRef} finalFocus={finalFocus} showCloseButton={false} showMaximizeButton={false}>
      <SheetHeader className="flex-row items-center justify-between p-0"><SheetTitle>{heading}</SheetTitle><SheetClose render={<Button variant="ghost" size="sm" className="min-h-11" />}>{t(($) => $.navigation.close)}</SheetClose></SheetHeader>
      {body}
    </SheetContent>
  </Sheet>;
  return <Popover open={open} onOpenChange={changeOpen}>
    {trigger && <PopoverTrigger render={trigger} />}
    <PopoverContent anchor={anchor} side="right" align="start" className="max-h-[min(36rem,80dvh)] w-80 max-w-[calc(100vw-1rem)]" initialFocus={inputRef} finalFocus={finalFocus}>
      <PopoverTitle className="px-2 text-title-sm">{heading}</PopoverTitle>
      {body}
    </PopoverContent>
  </Popover>;
}
