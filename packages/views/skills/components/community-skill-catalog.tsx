"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Download, HardDrive, Star } from "lucide-react";
import type { CommunitySkillRepo, SkillSummary } from "@multica/core/types";
import { communitySkillCatalogOptions } from "@multica/core/workspace/queries";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { IconTile } from "../../common/icon-tile";
import { PageLoading } from "../../common/page-loading";
import { useT } from "../../i18n";
import { getCommunityRepoPresentation } from "../lib/community-repo-presentation";
import {
  countImportedSkillsInRepo,
  filterCommunityRepos,
  pickLocalizedText,
} from "../lib/community-skill-helpers";
import { CommunityRepoDrawer } from "./community-repo-drawer";

interface CommunitySkillCatalogProps {
  workspaceId: string;
  active?: boolean;
  search: string;
  onClearSearch: () => void;
  skills: readonly SkillSummary[];
  onManualImport?: (trigger: HTMLButtonElement) => void;
}

const REPO_GRID_CLASS = "grid grid-cols-1 gap-3 @2xl/catalog:grid-cols-2 @6xl/catalog:grid-cols-3";

export function CommunitySkillCatalog({
  workspaceId,
  active = true,
  search,
  onClearSearch,
  skills,
  onManualImport,
}: CommunitySkillCatalogProps) {
  const { t, i18n } = useT("skills");
  const lang = i18n.language;
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [activeRepoId, setActiveRepoId] = useState<string | null>(null);

  const catalogQuery = useQuery({
    ...communitySkillCatalogOptions(workspaceId),
    enabled: !!workspaceId && active,
  });

  const categories = useMemo(() => catalogQuery.data?.categories ?? [], [catalogQuery.data]);
  const repos = useMemo(() => catalogQuery.data?.repos ?? [], [catalogQuery.data]);

  const filteredRepos = useMemo(
    () => filterCommunityRepos(repos, { category: selectedCategory, search, lang }),
    [repos, selectedCategory, search, lang],
  );

  const totalFilteredSkills = useMemo(
    () => filteredRepos.reduce((sum, repo) => sum + repo.skills.length, 0),
    [filteredRepos],
  );

  const activeRepo: CommunitySkillRepo | null = useMemo(
    () => repos.find((r) => r.id === activeRepoId) ?? null,
    [repos, activeRepoId],
  );

  const categoryLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, pickLocalizedText(cat.label, lang));
    }
    return map;
  }, [categories, lang]);

  if (catalogQuery.isPending && !catalogQuery.data) {
    return (
      <PageLoading label={t(($) => $.community.loading)}>
        <div className={REPO_GRID_CLASS}>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="space-y-3 rounded-lg border p-4">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          ))}
        </div>
      </PageLoading>
    );
  }

  if (catalogQuery.isError && !catalogQuery.data) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 py-4 text-caption text-muted-foreground">
        <span>{t(($) => $.community.load_failed)}</span>
        <Button variant="ghost" size="sm" onClick={() => void catalogQuery.refetch()}>
          {t(($) => $.create.template.retry)}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {categories.length > 0 && (
        <div role="group" aria-label={t(($) => $.categories.section_title)} className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={selectedCategory === null ? "secondary" : "ghost"}
            aria-pressed={selectedCategory === null}
            onClick={() => setSelectedCategory(null)}
          >
            {t(($) => $.categories.all)}
          </Button>
          {categories.map((cat) => (
            <Button
              key={cat.id}
              size="sm"
              variant={selectedCategory === cat.id ? "secondary" : "ghost"}
              aria-pressed={selectedCategory === cat.id}
              className={selectedCategory === cat.id ? "font-semibold" : "text-muted-foreground"}
              onClick={() => setSelectedCategory(cat.id)}
            >
              {pickLocalizedText(cat.label, lang)}
            </Button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-caption text-muted-foreground">
          {t(($) => $.community.result_summary, {
            repos: filteredRepos.length,
            skills: totalFilteredSkills,
          })}
        </p>
        {onManualImport && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={(event) => onManualImport(event.currentTarget)}
          >
            <Download className="size-3.5" aria-hidden />
            {t(($) => $.community.manual_online_import)}
          </Button>
        )}
      </div>

      {filteredRepos.length === 0 ? (
        <div className="space-y-3 py-5">
          <p className="text-body text-muted-foreground">
            {search.trim()
              ? t(($) => $.market.search_empty, { query: search.trim() })
              : t(($) => $.market.filter_empty)}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelectedCategory(null);
              onClearSearch();
            }}
          >
            {t(($) => $.market.clear_filters)}
          </Button>
        </div>
      ) : (
        <ul className={REPO_GRID_CLASS}>
          {filteredRepos.map((repo) => {
            const importedCount = countImportedSkillsInRepo(repo, skills);
            const selected = repo.id === activeRepoId;
            const presentation = getCommunityRepoPresentation(repo);
            return (
              <li key={repo.id} className="min-w-0">
                <article
                  className={cn(
                    "flex h-full min-w-0 flex-col rounded-lg border bg-card transition-colors",
                    selected && "border-primary ring-2 ring-primary/15",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setActiveRepoId(repo.id)}
                    className="flex min-w-0 flex-1 flex-col gap-3 rounded-lg p-4 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <div className="flex w-full min-w-0 items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <IconTile icon={presentation.icon} tone={presentation.tone} />
                        <div className="min-w-0">
                          <div className="truncate text-title-sm font-medium" title={repo.full_name}>
                            {repo.full_name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                            <span>{categoryLabelMap.get(repo.category) ?? repo.category}</span>
                            <span aria-hidden>·</span>
                            <span>{repo.license}</span>
                          </div>
                        </div>
                      </div>
                      <Badge variant="secondary" className="shrink-0 text-micro tabular-nums">
                        <Star className="size-3 fill-current" aria-hidden />
                        {repo.stars_label}
                      </Badge>
                    </div>

                    <p className="line-clamp-2 min-h-[2lh] text-body text-muted-foreground">
                      {pickLocalizedText(repo.summary, lang)}
                    </p>

                    <div className="flex flex-wrap gap-1">
                      {repo.skills.slice(0, 3).map((sk) => (
                        <span
                          key={sk.slug}
                          className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-micro text-foreground"
                        >
                          {sk.slug}
                        </span>
                      ))}
                      {repo.skills.length > 3 && (
                        <span className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
                          +{repo.skills.length - 3}
                        </span>
                      )}
                    </div>

                    <div className="mt-auto flex w-full items-center justify-between gap-2 border-t pt-2.5 text-caption">
                      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          {repo.mode === "embedded" ? (
                            <HardDrive className="size-3" aria-hidden />
                          ) : (
                            <Download className="size-3" aria-hidden />
                          )}
                          {t(($) => $.community.skill_count, { count: repo.skills.length })}
                        </span>
                        {importedCount > 0 && (
                          <span className="inline-flex items-center gap-1 font-medium text-success">
                            <Check className="size-3" aria-hidden />
                            {t(($) => $.community.imported_count, { count: importedCount })}
                          </span>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground">
                        {t(($) => $.community.inspect_and_assign)}
                        <ArrowRight className="size-3.5" aria-hidden />
                      </span>
                    </div>
                  </button>
                </article>
              </li>
            );
          })}
        </ul>
      )}

      <CommunityRepoDrawer
        workspaceId={workspaceId}
        repo={activeRepo}
        skills={skills}
        onClose={() => setActiveRepoId(null)}
      />
    </div>
  );
}
