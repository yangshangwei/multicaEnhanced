"use client";

import {
  ArrowLeft, Check, ChartSpline, CodeXml, Columns3, Compass, FlaskConical,
  Grid2X2, LayoutPanelLeft, Minimize2, Palette, PanelLeftClose, PanelLeftOpen,
  PenLine, Plus, SlidersHorizontal,
} from "lucide-react";
import type { ChatWorkbenchPreferences } from "@multica/core/chat";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { PageHeader } from "../../layout/page-header";

type Layout = ChatWorkbenchPreferences["layout"];

const layouts = [
  ["parallel", Columns3],
  ["focus", LayoutPanelLeft],
  ["overview", Grid2X2],
] as const;

export function ChatWorkbenchToolbar({
  preferences, showList, maximized, onToggleList, onChoose, onLayout, onSettings, onRestore, onBack,
}: {
  preferences: ChatWorkbenchPreferences;
  showList: boolean;
  maximized: boolean;
  onToggleList: () => void;
  onChoose: () => void;
  onLayout: (layout: Layout) => void;
  onSettings: (patch: Partial<ChatWorkbenchPreferences>) => void;
  onRestore: () => void;
  onBack: () => void;
}) {
  const { t } = useT("chat");
  const { layout, sessionIds, columns, fontSize } = preferences;
  const listLabel = showList ? t(($) => $.workbench.hide_list) : t(($) => $.workbench.show_list);
  return (
    <PageHeader className="gap-1 @container/toolbar">
      {sessionIds.length > 0 ? (
        <Button size="icon-sm" variant="ghost" title={listLabel} aria-label={listLabel} onClick={onToggleList}>
          {showList ? <PanelLeftClose /> : <PanelLeftOpen />}
        </Button>
      ) : <Grid2X2 aria-hidden className="mr-1 size-4 text-muted-foreground" />}
      <h1 className="min-w-0 flex-1 truncate text-body font-semibold">
        {t(($) => $.workbench.title)}
        {!showList && sessionIds.length > 0 && (
          <span className="ml-2 hidden text-caption font-normal text-muted-foreground @3xl/toolbar:inline">
            {t(($) => $.workbench.selected, { count: sessionIds.length })}
          </span>
        )}
      </h1>
      {maximized ? (
        <Button size="sm" variant="ghost" onClick={onRestore}>
          <Minimize2 />{t(($) => $.workbench.restore)}
        </Button>
      ) : sessionIds.length > 0 && (
        <>
          <div role="group" aria-label={t(($) => $.workbench.layout)} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
            {layouts.map(([key, Icon]) => (
              <Button
                key={key} size="sm" variant="ghost"
                aria-label={t(($) => $.workbench[key])}
                title={t(($) => $.workbench[key])}
                aria-pressed={layout === key}
                onClick={() => onLayout(key)}
                className={cn("gap-1.5 rounded-md px-2 text-caption text-muted-foreground",
                  layout === key && "bg-surface font-semibold text-foreground shadow-sm hover:bg-surface")}
              >
                <Icon className={layout === key ? "text-brand" : undefined} />
                <span className="hidden @2xl/toolbar:inline">{t(($) => $.workbench[key])}</span>
              </Button>
            ))}
          </div>
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t(($) => $.workbench.settings)} title={t(($) => $.workbench.settings)} />}>
              <SlidersHorizontal />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto min-w-56 gap-3 p-3">
              {layout === "parallel" && (
                <fieldset>
                  <legend className="mb-1.5 text-label">{t(($) => $.workbench.columns)}</legend>
                  <div className="flex gap-1">
                    {([0, 1, 2, 3] as const).map((n) => (
                      <Button key={n} size="sm" className="flex-1" variant={columns === n ? "brandSubtle" : "outline"}
                        aria-pressed={columns === n} onClick={() => onSettings({ columns: n })}>
                        {n || t(($) => $.workbench.auto)}
                      </Button>
                    ))}
                  </div>
                </fieldset>
              )}
              <fieldset>
                <legend className="mb-1.5 text-label">{t(($) => $.workbench.font_size)}</legend>
                <div className="flex gap-1">
                  {([12, 13, 14, 15, 16] as const).map((n) => (
                    <Button key={n} size="sm" variant={fontSize === n ? "brandSubtle" : "outline"}
                      aria-pressed={fontSize === n} onClick={() => onSettings({ fontSize: n })}>{t(($) => $.workbench.pixels, { size: n })}</Button>
                  ))}
                </div>
              </fieldset>
            </PopoverContent>
          </Popover>
        </>
      )}
      {sessionIds.length > 0 && (
        <Button size="sm" variant="outline" onClick={onChoose} title={t(($) => $.workbench.add)} aria-label={t(($) => $.workbench.add)}>
          <Plus /><span className="hidden @xl/toolbar:inline">{t(($) => $.workbench.add)}</span>
        </Button>
      )}
      <div className="mx-1 h-4 border-l" />
      <Button size="sm" variant="ghost" onClick={onBack} title={t(($) => $.workbench.back)} aria-label={t(($) => $.workbench.back)}>
        <ArrowLeft /><span className="hidden @lg/toolbar:inline">{t(($) => $.workbench.back)}</span>
      </Button>
    </PageHeader>
  );
}

export function ChatWorkbenchEmpty({ onChoose, hasChats }: { onChoose: () => void; hasChats: boolean }) {
  const { t } = useT("chat");
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto px-6 py-10 text-center">
      <div aria-hidden className="mb-10 grid -rotate-3 grid-cols-3 gap-2.5 [transform:perspective(660px)_rotateX(8deg)_rotateY(-9deg)]">
        {[Palette, CodeXml, FlaskConical, ChartSpline, Compass, PenLine].map((Icon, i) => (
          <div key={i} className={cn(
            "relative flex h-[88px] w-[70px] flex-col gap-1.5 rounded-lg border bg-surface p-2 text-faint-foreground shadow-xs",
            i === 1 && "-translate-y-2 scale-105 border-brand/60 text-brand shadow-sm ring-3 ring-brand/10",
          )}>
            <div className="mb-1 flex items-center gap-1"><Icon className="size-4 rounded-full bg-current/10 p-0.5" /><span className="h-1 w-6 rounded-full bg-current/50" /></div>
            <span className="h-1 rounded-full bg-current/15" />
            <span className="h-1 w-2/3 rounded-full bg-current/15" />
            <span className="mt-auto h-3.5 rounded-sm border border-current/25" />
            {i === 1 && <Check className="absolute -top-2 -right-2 size-5 rounded-full border-2 border-background bg-brand p-0.5 text-brand-foreground" />}
          </div>
        ))}
      </div>
      <h2 className="text-display-sm font-semibold">{t(($) => $.workbench.empty_title)}</h2>
      <p className="mt-3 text-body leading-relaxed text-muted-foreground">
        {hasChats ? t(($) => $.workbench.empty_description) : t(($) => $.workbench.start_first)}
        <br />{t(($) => $.workbench.empty_detail)}
      </p>
      {hasChats && (
        <Button size="lg" className="mt-6" onClick={onChoose}>
          <Plus />{t(($) => $.workbench.empty_action)}
        </Button>
      )}
      <p className="mt-4 text-caption text-muted-foreground">{t(($) => $.workbench.empty_hint)}</p>
    </div>
  );
}
