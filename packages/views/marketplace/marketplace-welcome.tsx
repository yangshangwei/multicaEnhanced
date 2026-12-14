"use client";

import { ArrowDownRight, BookOpen, Bot, Circle, ClipboardList, Plug, UsersRound } from "lucide-react";
import { DOCS_SLUGS } from "@multica/core/docs";
import { useWorkspacePaths } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { PAGE_GUTTER } from "../layout/page-header";
import { AppLink } from "../navigation";

export const MARKETPLACE_CATEGORIES = [
  { value: "mcp", copyKey: "mcp", icon: Plug, docs: DOCS_SLUGS.mcp },
  { value: "skills", copyKey: "skills", icon: ClipboardList, docs: DOCS_SLUGS.skills },
  { value: "squad-templates", copyKey: "squad_templates", icon: UsersRound, docs: DOCS_SLUGS.squads },
  { value: "agent-templates", copyKey: "agent_templates", icon: Bot, docs: DOCS_SLUGS.agents },
] as const;

export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number];

function ExamplePopover({ category }: { category: MarketplaceCategory }) {
  const { t } = useT("layout");
  const paths = useWorkspacePaths();
  const { icon: Icon, copyKey } = category;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1.5 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
          />
        }
      >
        <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{t(($) => $.marketplace.example.show)}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        aria-label={t(($) => $.marketplace.example.label)}
        className="w-[min(24rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0"
      >
        <div className="flex items-start gap-2 border-b border-surface-border px-3.5 py-3">
          <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-body font-semibold text-foreground [overflow-wrap:anywhere]">
            {t(($) => $.marketplace.example.task)}
          </p>
          <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
            {t(($) => $.marketplace.example.label)}
          </span>
        </div>
        <div aria-live="polite" className="space-y-2.5 px-3.5 py-3">
          <div className="flex items-start gap-2.5 rounded-md bg-brand/8 px-2.5 py-2 text-info-foreground dark:bg-brand/12">
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-body font-semibold [overflow-wrap:anywhere]">
                {t(($) => $.marketplace[copyKey].resource)}
              </p>
              <p className="mt-0.5 text-label text-foreground [overflow-wrap:anywhere]">
                {t(($) => $.marketplace[copyKey].setup)}
              </p>
            </div>
          </div>
          <p className="flex items-start gap-2 px-1 text-label text-muted-foreground [overflow-wrap:anywhere]">
            <ArrowDownRight className="mt-0.5 size-4 shrink-0 text-info-foreground" aria-hidden="true" />
            <span>{t(($) => $.marketplace[copyKey].outcome)}</span>
          </p>
        </div>
        <div className="border-t border-surface-border px-3.5 py-2">
          <AppLink
            href={paths.docsPage(category.docs)}
            className="inline-flex min-h-8 items-center gap-1.5 text-caption text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
          >
            <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t(($) => $.marketplace.example.docs)}</span>
          </AppLink>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function MarketplaceWelcome({ category }: { category: MarketplaceCategory }) {
  const { t } = useT("layout");

  return (
    <div className={cn("@container/market flex shrink-0 flex-wrap items-center justify-end gap-x-2 border-b border-surface-border bg-background", PAGE_GUTTER)}>
      <TabsList
        variant="line"
        activateOnFocus={false}
        aria-label={t(($) => $.marketplace.type_label)}
        className="grid w-full min-w-0 grid-cols-2 justify-start gap-1 p-0 data-[orientation=horizontal]:h-auto @min-[40rem]/market:flex @min-[40rem]/market:flex-1"
      >
        {MARKETPLACE_CATEGORIES.map(({ value, icon: Icon, copyKey }) => (
          <TabsTrigger
            key={value}
            value={value}
            title={t(($) => $.marketplace[copyKey].purpose)}
            className="min-h-11 flex-none gap-1.5 rounded-none px-1 py-1 text-label font-medium whitespace-normal text-muted-foreground hover:text-foreground data-active:font-semibold data-active:text-foreground data-[orientation=horizontal]:after:bottom-0 data-[orientation=horizontal]:after:h-0.5 after:bg-brand @min-[40rem]/market:px-2.5"
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t(($) => $.marketplace[copyKey].label)}</span>
          </TabsTrigger>
        ))}
      </TabsList>
      <ExamplePopover category={category} />
    </div>
  );
}
