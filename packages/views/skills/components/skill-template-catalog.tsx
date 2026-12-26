"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useSkillsViewStore, type SkillMarketSource } from "@multica/core/skills/stores";
import type { SkillSummary } from "@multica/core/types";
import { communitySkillCatalogOptions, skillTemplateListOptions } from "@multica/core/workspace/queries";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { PageLoading } from "../../common/page-loading";
import { useT } from "../../i18n";
import { useSkillCategoryLabels } from "../hooks/use-skill-category-labels";
import { filterSkillMarketItems, getSkillMarketCategories } from "../lib/skill-market";
import { getSkillTemplateDiscoveryItems } from "../lib/skill-template-discovery";
import { CommunitySkillCatalog } from "./community-skill-catalog";
import { SkillTemplateCard } from "./skill-template-card";

interface SkillTemplateCatalogProps {
  workspaceId: string;
  skills: readonly SkillSummary[] | undefined;
  skillsError: boolean;
  active?: boolean;
  poll?: boolean;
  searchRef?: RefObject<HTMLInputElement | null>;
  onPreview: (templateName: string, trigger: HTMLButtonElement) => void;
  onCreate: (trigger: HTMLButtonElement) => void;
  onManualImport?: (trigger: HTMLButtonElement) => void;
}

// Key only the local browsing state. Workspace preferences rehydrate in core.
export function SkillTemplateCatalog(props: SkillTemplateCatalogProps) {
  return <SkillTemplateCatalogContent key={props.workspaceId} {...props} />;
}

const GRID_CLASS = "grid grid-cols-1 gap-3 @2xl/catalog:grid-cols-2 @5xl/catalog:grid-cols-3 @7xl/catalog:grid-cols-4";

function SkillTemplateCatalogContent({ workspaceId, skills, skillsError, active = true, poll = active, searchRef, onPreview, onCreate, onManualImport }: SkillTemplateCatalogProps) {
  const { t } = useT("skills");
  const categoryLabels = useSkillCategoryLabels();
  const source = useSkillsViewStore((state) => state.marketSource);
  const setSource = useSkillsViewStore((state) => state.setMarketSource);
  const category = useSkillsViewStore((state) => state.marketCategory);
  const setCategory = useSkillsViewStore((state) => state.setMarketCategory);
  const [search, setSearch] = useState("");
  const catalog = useQuery({
    ...skillTemplateListOptions(workspaceId, { poll: active && poll && source !== "community" }),
    enabled: !!workspaceId && active,
  });
  const communityCatalog = useQuery({
    ...communitySkillCatalogOptions(workspaceId),
    enabled: !!workspaceId && active && source === "community",
  });
  const hasData = catalog.data !== undefined;
  const items = useMemo(() => getSkillTemplateDiscoveryItems(catalog.data ?? [], t), [catalog.data, t]);
  const deploymentItems = items.filter((item) => item.source === "deployment");
  const isCommunity = source === "community";
  const templateSource = isCommunity ? "all" : source;
  const categories = useMemo(() => getSkillMarketCategories(items, templateSource), [items, templateSource]);
  const filteredItems = filterSkillMarketItems(items, { source: templateSource, category, search });
  const communitySkillTotal = useMemo(
    () => (communityCatalog.data?.repos ?? []).reduce((sum, repo) => sum + repo.skills.length, 0),
    [communityCatalog.data],
  );
  const sourceCounts: Record<SkillMarketSource, number | undefined> = {
    all: items.length,
    deployment: deploymentItems.length,
    builtin: items.length - deploymentItems.length,
    community: communityCatalog.data ? communitySkillTotal : undefined,
  };
  const sourceLabels: Record<SkillMarketSource, string> = {
    all: t(($) => $.market.source_all),
    deployment: t(($) => $.market.source_deployment),
    builtin: t(($) => $.market.source_builtin),
    community: t(($) => $.market.source_community),
  };

  useEffect(() => {
    if (active && hasData && !catalog.isError && !isCommunity && category !== null && !categories.includes(category)) setCategory(null);
  }, [active, hasData, catalog.isError, isCommunity, category, categories, setCategory]);

  function selectSource(next: SkillMarketSource) {
    setSource(next);
    if (next !== "community" && hasData && category !== null && !getSkillMarketCategories(items, next).includes(category)) setCategory(null);
    if (next === "deployment") void catalog.refetch({ cancelRefetch: false });
  }

  const status = catalog.isError ? (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
      <span>{hasData ? t(($) => $.create.template.refresh_failed) : t(($) => $.create.template.load_failed)}</span>
      <Button variant="ghost" size="sm" onClick={() => void catalog.refetch()}>{t(($) => $.create.template.retry)}</Button>
    </div>
  ) : hasData && catalog.isFetching ? (
    <PageLoading compact label={t(($) => $.create.template.refreshing)}>
      <p role="status" className="text-caption text-muted-foreground">{t(($) => $.create.template.refreshing)}</p>
    </PageLoading>
  ) : null;

  function renderCard(item: (typeof items)[number]) {
    return <SkillTemplateCard item={item} skills={skills} skillsError={skillsError} onPreview={onPreview} />;
  }

  return (
    <div className="min-w-0 @container/catalog">
      <div className="space-y-4">
        <div className="space-y-3">
          <div className="relative max-w-xl">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={isCommunity ? t(($) => $.community.search_label) : t(($) => $.market.search)}
              placeholder={isCommunity ? t(($) => $.community.search_placeholder) : t(($) => $.market.search_placeholder)}
              className="pl-9"
            />
          </div>
          <Tabs value={source} onValueChange={(next) => { if (next === "all" || next === "deployment" || next === "builtin" || next === "community") selectSource(next); }}>
            <TabsList aria-label={t(($) => $.market.sources_label)} className="max-w-full flex-wrap justify-start gap-1 bg-transparent p-0 data-[orientation=horizontal]:h-auto">
              {(["all", "deployment", "builtin", "community"] as const).map((value) => (
                <TabsTrigger key={value} value={value} aria-label={sourceLabels[value]} className="min-h-9 flex-none gap-1.5 whitespace-normal px-3 data-active:border-border data-active:bg-muted data-active:font-semibold dark:data-active:bg-muted">
                  {sourceLabels[value]}
                  {value === "community" && (
                    <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-semibold">
                      {t(($) => $.community.badge_open_source)}
                    </Badge>
                  )}
                  {(value === "community" ? sourceCounts.community !== undefined : hasData) && (
                    <span className="text-caption tabular-nums text-muted-foreground">{sourceCounts[value]}</span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {!isCommunity && categories.length > 1 && (
            <div role="group" aria-label={t(($) => $.categories.section_title)} className="flex flex-wrap gap-1.5">
              <Button size="sm" variant={category === null ? "secondary" : "ghost"} aria-pressed={category === null} onClick={() => setCategory(null)}>{t(($) => $.categories.all)}</Button>
              {categories.map((value) => (
                <Button key={value} size="sm" variant={category === value ? "secondary" : "ghost"} aria-pressed={category === value} className={category === value ? "font-semibold" : "text-muted-foreground"} onClick={() => setCategory(value)}>{categoryLabels[value]}</Button>
              ))}
            </div>
          )}
        </div>
        {isCommunity ? (
          <CommunitySkillCatalog
            workspaceId={workspaceId}
            active={active}
            search={search}
            onClearSearch={() => setSearch("")}
            skills={skills ?? []}
            onManualImport={onManualImport}
          />
        ) : (
          <>
            {status}
            {!hasData ? (
              !catalog.isError && (
                <PageLoading label={t(($) => $.create.template.loading)}>
                  <CatalogSkeleton label={t(($) => $.create.template.loading)} />
                </PageLoading>
              )
            ) : items.length === 0 ? (
              <div className="space-y-3 py-8">
                <h3 className="text-title-sm font-medium">{t(($) => $.market.empty_title)}</h3>
                <p className="text-body text-muted-foreground">{t(($) => $.market.empty_description)}</p>
                <Button onClick={(event) => onCreate(event.currentTarget)}>{t(($) => $.page.new_skill)}</Button>
              </div>
            ) : sourceCounts[templateSource] === 0 ? (
              <div className="space-y-3 py-5">
                <p className="text-body text-muted-foreground">{templateSource === "deployment" ? t(($) => $.market.deployment_empty) : t(($) => $.market.builtin_empty)}</p>
                <Button variant="outline" size="sm" onClick={() => selectSource(templateSource === "deployment" ? "builtin" : "all")}>{templateSource === "deployment" ? t(($) => $.market.browse_builtin) : t(($) => $.market.browse_all)}</Button>
              </div>
            ) : (
              <>
                {templateSource === "all" && deploymentItems.length === 0 && <p className="text-caption text-muted-foreground">{t(($) => $.market.deployment_empty)}</p>}
                <p role="status" className="text-caption text-muted-foreground">{t(($) => $.market.result_count, { count: filteredItems.length })}</p>
                {filteredItems.length === 0 ? (
                  <div className="space-y-3 py-5">
                    <p className="text-body text-muted-foreground">{search.trim() ? t(($) => $.market.search_empty, { query: search.trim() }) : t(($) => $.market.filter_empty)}</p>
                    <Button variant="outline" size="sm" onClick={() => { setSearch(""); setCategory(null); }}>{t(($) => $.market.clear_filters)}</Button>
                  </div>
                ) : (
                  <ul className={GRID_CLASS}>{filteredItems.map((item) => <li key={item.template.name} className="min-w-0">{renderCard(item)}</li>)}</ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function CatalogSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className={GRID_CLASS}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="space-y-3 rounded-lg border p-4">
          <Skeleton className="size-10 rounded-lg" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}
