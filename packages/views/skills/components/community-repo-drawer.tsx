"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Download,
  ExternalLink,
  FileCode2,
  GitBranch,
  HardDrive,
  Loader2,
  Scale,
  Sparkles,
  Star,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import { useWorkspacePaths } from "@multica/core/paths";
import { writeSkillPresentationMeta } from "@multica/core/skills";
import type {
  Agent,
  CommunitySkillEntry,
  CommunitySkillRepo,
  Skill,
  SkillSummary,
} from "@multica/core/types";
import {
  agentListOptions,
  communitySkillDetailOptions,
  workspaceKeys,
} from "@multica/core/workspace/queries";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { openExternal } from "../../platform";
import {
  buildUniqueCommunitySkillName,
  findWorkspaceSkillForCommunity,
  mapCommunityCategoryToSkillCategory,
  pickLocalizedList,
  pickLocalizedText,
} from "../lib/community-skill-helpers";
import { isNameConflictError } from "../lib/utils";

const COMMUNITY_ONLINE_IMPORT_TIMEOUT_MS = 4000;
const COMMUNITY_DRAWER_DEFAULT_WIDTH = 768;
const COMMUNITY_DRAWER_MIN_WIDTH = 480;

interface CommunityImportOutcome {
  skill: Skill;
  usedOfflineFallback: boolean;
}

interface CommunityRepoDrawerProps {
  workspaceId: string;
  repo: CommunitySkillRepo | null;
  skills: readonly SkillSummary[];
  onClose: () => void;
}

export function CommunityRepoDrawer({
  workspaceId,
  repo,
  skills,
  onClose,
}: CommunityRepoDrawerProps) {
  const { t, i18n } = useT("skills");
  const lang = i18n.language;
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const queryClient = useQueryClient();

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<"guide" | "source" | "license">("guide");
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(COMMUNITY_DRAWER_DEFAULT_WIDTH);
  const [viewportWidth, setViewportWidth] = useState(COMMUNITY_DRAWER_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    handle: HTMLDivElement;
  } | null>(null);
  const [conflictDialog, setConflictDialog] = useState<{
    existing: SkillSummary;
    renameValue: string;
  } | null>(null);

  const maxDrawerWidth = viewportWidth < 640 ? viewportWidth : viewportWidth - 32;
  const minDrawerWidth = Math.min(COMMUNITY_DRAWER_MIN_WIDTH, maxDrawerWidth);
  const renderedDrawerWidth = Math.min(maxDrawerWidth, Math.max(minDrawerWidth, drawerWidth));

  const releaseResize = useCallback(() => {
    const drag = resizeRef.current;
    resizeRef.current = null;
    if (drag?.handle.hasPointerCapture(drag.pointerId)) {
      drag.handle.releasePointerCapture(drag.pointerId);
    }
  }, []);

  useEffect(() => {
    const updateViewport = () => setViewportWidth(window.innerWidth);
    updateViewport();
    window.addEventListener("resize", updateViewport);
    return () => window.removeEventListener("resize", updateViewport);
  }, []);

  useEffect(() => {
    setResizing(false);
    return releaseResize;
  }, [repo?.id, releaseResize]);

  function startResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    releaseResize();
    event.currentTarget.focus();
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: renderedDrawerWidth,
      handle: event.currentTarget,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setResizing(true);
  }

  function moveResize(event: PointerEvent<HTMLDivElement>) {
    const drag = resizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrawerWidth(Math.min(maxDrawerWidth, Math.max(minDrawerWidth,
      Math.round(drag.startWidth + drag.startX - event.clientX),
    )));
  }

  function endResize(event: PointerEvent<HTMLDivElement>) {
    if (resizeRef.current?.pointerId !== event.pointerId) return;
    releaseResize();
    setResizing(false);
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 64 : 32;
    let nextWidth: number;
    switch (event.key) {
      case "ArrowLeft": nextWidth = renderedDrawerWidth + step; break;
      case "ArrowRight": nextWidth = renderedDrawerWidth - step; break;
      case "Home": nextWidth = minDrawerWidth; break;
      case "End": nextWidth = maxDrawerWidth; break;
      default: return;
    }
    event.preventDefault();
    setDrawerWidth(Math.min(maxDrawerWidth, Math.max(minDrawerWidth, nextWidth)));
  }

  useEffect(() => {
    setSelectedSlug(null);
    setDetailTab("guide");
    setSelectedAgentIds([]);
    setConflictDialog(null);
  }, [repo?.id]);

  const activeSkill: CommunitySkillEntry | null = useMemo(() => {
    if (!repo) return null;
    return repo.skills.find((s) => s.slug === selectedSlug) ?? repo.skills[0] ?? null;
  }, [repo, selectedSlug]);

  const agentsQuery = useQuery({
    ...agentListOptions(workspaceId),
    enabled: !!workspaceId && !!repo,
  });

  const activeAgents: Agent[] = useMemo(
    () => (agentsQuery.data ?? []).filter((agent) => !agent.archived_at),
    [agentsQuery.data],
  );

  const detailQuery = useQuery({
    ...communitySkillDetailOptions(workspaceId, repo?.id ?? null, activeSkill?.slug ?? null),
    enabled: !!workspaceId && !!repo && !!activeSkill,
  });

  const workspaceMatch = useMemo(() => {
    if (!activeSkill) return { exactOriginMatch: null, nameConflictMatch: null };
    return findWorkspaceSkillForCommunity(activeSkill, skills);
  }, [activeSkill, skills]);

  const existingWorkspaceSkill = workspaceMatch.exactOriginMatch ?? workspaceMatch.nameConflictMatch;

  function toggleAgent(agentId: string) {
    setSelectedAgentIds((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId],
    );
  }

  async function assignToSelectedAgents(skillId: string): Promise<number> {
    if (selectedAgentIds.length === 0) return 0;
    await Promise.all(
      selectedAgentIds.map((agentId) => api.addAgentSkills(agentId, { skill_ids: [skillId] })),
    );
    return selectedAgentIds.length;
  }

  async function invalidateAfterMutation() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceKeys.skills(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: workspaceKeys.agents(workspaceId) }),
    ]);
  }

  async function createSkillFromEmbedded(targetName: string): Promise<Skill> {
    if (!repo || !activeSkill) {
      throw new Error("No community skill selected");
    }
    const detail = detailQuery.data ?? await api.getCommunitySkillDetail(workspaceId, repo.id, activeSkill.slug);
    const config = writeSkillPresentationMeta(
      {
        origin: {
          type: "github",
          source_url: activeSkill.github_url,
          owner: repo.owner,
          repo: repo.repo,
          ref: repo.default_branch,
          path: activeSkill.upstream_path,
          commit: repo.commit,
          license: repo.license,
        },
      },
      {
        category: mapCommunityCategoryToSkillCategory(repo.category),
        icon: "sparkles",
      },
    );

    return api.createSkill(
      {
        name: targetName,
        description: pickLocalizedText(activeSkill.summary, lang),
        content: detail.content ?? "",
        files: detail.files ?? [],
        config,
      },
      { workspaceId },
    );
  }

  async function createSkillFromCommunity(
    targetName: string,
    renameOnImport: boolean,
  ): Promise<CommunityImportOutcome> {
    if (!repo || !activeSkill) {
      throw new Error("No community skill selected");
    }

    if (repo.mode === "github_import") {
      const skill = await api.importSkill({
        url: activeSkill.github_url,
        on_conflict: renameOnImport ? "rename" : "fail",
      });
      return { skill, usedOfflineFallback: false };
    }

    // Online-first with automatic offline fallback: try fetching the latest
    // snapshot from GitHub under a short timeout, and fall back to the
    // backend-embedded copy if offline, timed out, or rate-limited.
    try {
      const skill = await api.importSkill(
        {
          url: activeSkill.github_url,
          on_conflict: renameOnImport ? "rename" : "fail",
        },
        { timeoutMs: COMMUNITY_ONLINE_IMPORT_TIMEOUT_MS },
      );
      return { skill, usedOfflineFallback: false };
    } catch (err) {
      if (err instanceof Error && isNameConflictError(err.message)) {
        throw err;
      }
      const skill = await createSkillFromEmbedded(targetName);
      return { skill, usedOfflineFallback: true };
    }
  }

  function notifySuccess(
    skillId: string,
    assignedCount: number,
    reused: boolean,
    usedOfflineFallback = false,
  ) {
    let message: string;
    if (usedOfflineFallback) {
      message = assignedCount > 0
        ? t(($) => $.community.toast_offline_fallback_and_assigned, { count: assignedCount })
        : t(($) => $.community.toast_offline_fallback);
    } else if (assignedCount > 0) {
      message = reused
        ? t(($) => $.community.toast_reused_and_assigned, { count: assignedCount })
        : t(($) => $.community.toast_imported_and_assigned, { count: assignedCount });
    } else {
      message = t(($) => $.community.toast_imported);
    }

    toast.success(message, {
      action: {
        label: t(($) => $.market.open_created),
        onClick: () => navigation.push(paths.skillDetail(skillId)),
      },
    });
  }

  async function handlePrimaryAction() {
    if (!repo || !activeSkill || submitting) return;

    // If a skill with the same slug already exists in workspace, ask user whether
    // to reuse the existing copy or import under a renamed slug.
    if (workspaceMatch.nameConflictMatch) {
      setConflictDialog({
        existing: workspaceMatch.nameConflictMatch,
        renameValue: buildUniqueCommunitySkillName(activeSkill.slug, skills),
      });
      return;
    }

    setSubmitting(true);
    try {
      let targetSkillId: string;
      let reused = false;
      let usedOfflineFallback = false;

      if (workspaceMatch.exactOriginMatch) {
        targetSkillId = workspaceMatch.exactOriginMatch.id;
        reused = true;
      } else {
        const outcome = await createSkillFromCommunity(activeSkill.slug, false);
        targetSkillId = outcome.skill.id;
        usedOfflineFallback = outcome.usedOfflineFallback;
      }

      const assignedCount = await assignToSelectedAgents(targetSkillId);
      await invalidateAfterMutation();
      notifySuccess(targetSkillId, assignedCount, reused, usedOfflineFallback);
    } catch (err) {
      if (err instanceof Error && isNameConflictError(err.message)) {
        const fallbackExisting = skills.find(
          (s) => s.name.toLowerCase() === activeSkill.slug.toLowerCase(),
        );
        if (fallbackExisting) {
          setConflictDialog({
            existing: fallbackExisting,
            renameValue: buildUniqueCommunitySkillName(activeSkill.slug, skills),
          });
          return;
        }
      }
      toast.error(err instanceof Error ? err.message : t(($) => $.community.toast_failed));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReuseExisting() {
    if (!conflictDialog || submitting) return;
    const existingId = conflictDialog.existing.id;
    setConflictDialog(null);
    setSubmitting(true);
    try {
      const assignedCount = await assignToSelectedAgents(existingId);
      await invalidateAfterMutation();
      notifySuccess(existingId, assignedCount, true, false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t(($) => $.community.toast_failed));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRenameImport() {
    if (!conflictDialog || !repo || !activeSkill || submitting) return;
    const desiredName = conflictDialog.renameValue.trim();
    if (!desiredName) return;
    setConflictDialog(null);
    setSubmitting(true);
    try {
      const outcome = await createSkillFromCommunity(desiredName, true);
      const assignedCount = await assignToSelectedAgents(outcome.skill.id);
      await invalidateAfterMutation();
      notifySuccess(outcome.skill.id, assignedCount, false, outcome.usedOfflineFallback);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t(($) => $.community.toast_failed));
    } finally {
      setSubmitting(false);
    }
  }

  const primaryButtonLabel = useMemo(() => {
    if (submitting) return t(($) => $.community.importing);
    if (selectedAgentIds.length > 0) {
      return existingWorkspaceSkill
        ? t(($) => $.community.assign_to_agents, { count: selectedAgentIds.length })
        : t(($) => $.community.import_and_assign, { count: selectedAgentIds.length });
    }
    return existingWorkspaceSkill
      ? t(($) => $.community.import_new_or_reuse)
      : t(($) => $.community.import_only);
  }, [submitting, selectedAgentIds.length, existingWorkspaceSkill, t]);

  return (
    <>
      <Sheet open={!!repo} onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent
          side="right"
          showMaximizeButton={false}
          data-resizing={resizing}
          style={{ width: renderedDrawerWidth, maxWidth: "100vw" }}
          className="flex flex-col gap-0 overflow-hidden p-0 data-[resizing=true]:select-none data-[resizing=true]:transition-none data-[resizing=true]:[&_*]:cursor-col-resize"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t(($) => $.community.resize_drawer)}
            aria-valuemin={minDrawerWidth}
            aria-valuemax={maxDrawerWidth}
            aria-valuenow={renderedDrawerWidth}
            aria-keyshortcuts="ArrowLeft ArrowRight Home End"
            title={t(($) => $.community.resize_drawer)}
            tabIndex={0}
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
            onKeyDown={resizeWithKeyboard}
            onDoubleClick={() => setDrawerWidth(COMMUNITY_DRAWER_DEFAULT_WIDTH)}
            className="group absolute inset-y-0 left-0 z-20 hidden w-3 touch-none cursor-col-resize items-center justify-start outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex"
          >
            <span aria-hidden className="ml-0.5 h-8 w-1 rounded-full bg-border transition-colors group-hover:bg-brand group-focus-visible:bg-brand" />
          </div>
          {repo && activeSkill && (
            <>
              <SheetHeader className="border-b border-surface-border px-5 py-4 pr-12">
                <div className="flex flex-wrap items-center gap-2">
                  <SheetTitle className="text-title-sm font-semibold">
                    {repo.full_name}
                  </SheetTitle>
                  <Badge variant="outline" className="text-caption font-medium">
                    {repo.license}
                  </Badge>
                  <Badge variant="secondary" className="text-caption tabular-nums">
                    <Star className="size-3 fill-current" aria-hidden />
                    {repo.stars_label}
                  </Badge>
                  <Badge
                    variant={repo.mode === "embedded" ? "secondary" : "outline"}
                    className="gap-1 text-caption"
                  >
                    {repo.mode === "embedded" ? (
                      <>
                        <HardDrive className="size-3" aria-hidden />
                        {t(($) => $.community.mode_embedded)}
                      </>
                    ) : (
                      <>
                        <Download className="size-3" aria-hidden />
                        {t(($) => $.community.mode_github_import)}
                      </>
                    )}
                  </Badge>
                </div>
                <SheetDescription className="mt-1 text-caption text-muted-foreground">
                  {pickLocalizedText(repo.summary, lang)}
                </SheetDescription>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-caption">
                  <button
                    type="button"
                    onClick={() => openExternal(repo.url)}
                    className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3" aria-hidden />
                    {t(($) => $.community.open_github_repo)}
                  </button>
                  {repo.upstream_url && (
                    <button
                      type="button"
                      onClick={() => openExternal(repo.upstream_url!)}
                      className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                    >
                      <GitBranch className="size-3" aria-hidden />
                      {t(($) => $.community.open_upstream)}
                    </button>
                  )}
                  <span className="font-mono text-micro text-muted-foreground">
                    @{repo.commit.slice(0, 7)}
                  </span>
                </div>
              </SheetHeader>

              {/* Scrollable middle: Skill list in repo + Selected skill guide/source/license */}
              <div className="min-h-0 flex-1 overflow-y-auto">
                <section className="border-b border-surface-border bg-muted/30 px-5 py-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-caption font-semibold text-muted-foreground">
                      {t(($) => $.community.skills_in_repo, { count: repo.skills.length })}
                    </h3>
                  </div>
                  <div className="space-y-1.5" role="listbox" aria-label={repo.full_name}>
                    {repo.skills.map((entry) => {
                      const selected = entry.slug === activeSkill.slug;
                      const match = findWorkspaceSkillForCommunity(entry, skills);
                      const imported = !!(match.exactOriginMatch || match.nameConflictMatch);
                      return (
                        <button
                          key={entry.slug}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => setSelectedSlug(entry.slug)}
                          className={cn(
                            "flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
                            selected
                              ? "border-primary/50 bg-primary/8"
                              : "border-border bg-card hover:bg-accent/40",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-body font-medium">
                              {entry.slug}
                            </div>
                            <div className="line-clamp-1 text-caption text-muted-foreground">
                              {pickLocalizedText(entry.summary, lang)}
                            </div>
                          </div>
                          {imported ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-micro font-medium text-success">
                              <Check className="size-3" aria-hidden />
                              {t(($) => $.community.status_imported)}
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-micro text-muted-foreground">
                              {t(($) => $.community.status_not_imported)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="px-5 py-4">
                  <Tabs
                    className="min-w-0 flex-col"
                    value={detailTab}
                    onValueChange={(v) => {
                      if (v === "guide" || v === "source" || v === "license") setDetailTab(v);
                    }}
                  >
                    <TabsList variant="line" className="mb-4 w-full flex-wrap justify-start gap-x-4 gap-y-2 border-b p-0 data-[orientation=horizontal]:h-auto">
                      <TabsTrigger value="guide" className="gap-1.5 px-1 pb-2 text-caption">
                        <Sparkles className="size-3.5" aria-hidden />
                        {t(($) => $.community.tab_guide)}
                      </TabsTrigger>
                      <TabsTrigger value="source" className="gap-1.5 px-1 pb-2 text-caption">
                        <FileCode2 className="size-3.5" aria-hidden />
                        {t(($) => $.community.tab_source)}
                      </TabsTrigger>
                      <TabsTrigger value="license" className="gap-1.5 px-1 pb-2 text-caption">
                        <Scale className="size-3.5" aria-hidden />
                        {t(($) => $.community.tab_license)}
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent value="guide" className="space-y-4">
                      <div>
                        <h4 className="mb-1 text-caption font-semibold text-foreground">
                          {t(($) => $.community.section_intro)}
                        </h4>
                        <p className="text-body leading-relaxed text-muted-foreground">
                          {pickLocalizedText(activeSkill.summary, lang)}
                        </p>
                      </div>

                      <div>
                        <h4 className="mb-1.5 text-caption font-semibold text-foreground">
                          {t(($) => $.community.section_use_cases)}
                        </h4>
                        <ul className="list-disc space-y-1 pl-4 text-body text-muted-foreground">
                          {pickLocalizedList(activeSkill.use_cases, lang).map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>

                      <div>
                        <h4 className="mb-1.5 text-caption font-semibold text-foreground">
                          {t(($) => $.community.section_usage_steps)}
                        </h4>
                        <ol className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-body text-foreground">
                          {pickLocalizedList(activeSkill.usage_steps, lang).map((step, idx) => (
                            <li key={idx} className="flex items-start gap-2 text-caption leading-relaxed">
                              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/12 text-micro font-semibold text-primary">
                                {idx + 1}
                              </span>
                              <span>{step}</span>
                            </li>
                          ))}
                        </ol>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-caption text-muted-foreground">
                        <span className="truncate font-mono text-micro">
                          {repo.full_name}/{activeSkill.upstream_path}
                        </span>
                        <button
                          type="button"
                          onClick={() => openExternal(activeSkill.github_url)}
                          className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground hover:underline"
                        >
                          {t(($) => $.community.view_on_github)}
                          <ExternalLink className="size-3" aria-hidden />
                        </button>
                      </div>
                    </TabsContent>

                    <TabsContent value="source" className="space-y-3">
                      {repo.mode === "github_import" ? (
                        <div className="space-y-2 rounded-lg border bg-muted/30 p-4 text-caption text-muted-foreground">
                          <p>{t(($) => $.community.github_import_source_notice)}</p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openExternal(activeSkill.github_url)}
                          >
                            <ExternalLink className="mr-1.5 size-3.5" aria-hidden />
                            {t(($) => $.community.view_on_github)}
                          </Button>
                        </div>
                      ) : detailQuery.isPending ? (
                        <div className="flex items-center gap-2 py-6 text-caption text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" />
                          {t(($) => $.create.template.loading)}
                        </div>
                      ) : detailQuery.isError ? (
                        <p className="text-caption text-destructive">
                          {t(($) => $.community.detail_load_failed)}
                        </p>
                      ) : (
                        <>
                          {detailQuery.data?.files && detailQuery.data.files.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {detailQuery.data.files.map((f) => (
                                <Badge key={f.path} variant="outline" className="font-mono text-micro">
                                  {f.path}
                                </Badge>
                              ))}
                            </div>
                          )}
                          <pre className="max-h-80 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-caption leading-relaxed whitespace-pre-wrap text-foreground">
                            {detailQuery.data?.content || ""}
                          </pre>
                        </>
                      )}
                    </TabsContent>

                    <TabsContent value="license" className="space-y-3">
                      <div className="rounded-lg border bg-muted/30 p-3 text-caption text-muted-foreground space-y-1">
                        <div>
                          <strong className="text-foreground">{t(($) => $.community.upstream_repo)}:</strong>{" "}
                          {repo.full_name}
                        </div>
                        <div>
                          <strong className="text-foreground">{t(($) => $.community.upstream_commit)}:</strong>{" "}
                          <span className="font-mono">{repo.commit}</span>
                        </div>
                        <div>
                          <strong className="text-foreground">{t(($) => $.community.upstream_license)}:</strong>{" "}
                          {repo.license}
                        </div>
                      </div>
                      {detailQuery.data?.license_text ? (
                        <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-caption leading-relaxed whitespace-pre-wrap text-muted-foreground">
                          {detailQuery.data.license_text}
                        </pre>
                      ) : (
                        <p className="text-caption text-muted-foreground">
                          {t(($) => $.community.license_external_notice)}
                        </p>
                      )}
                    </TabsContent>
                  </Tabs>
                </section>
              </div>

              {/* Sticky Footer: Direct Multi-Agent Assignment */}
              <div className="shrink-0 space-y-3 border-t border-surface-border bg-card px-5 py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-caption font-semibold text-foreground">
                    <UserCheck className="size-3.5 text-primary" aria-hidden />
                    {t(($) => $.community.assign_agents_title)}
                  </span>
                  <span className="text-caption text-muted-foreground">
                    {selectedAgentIds.length > 0
                      ? t(($) => $.community.selected_agents_count, { count: selectedAgentIds.length })
                      : t(($) => $.community.assign_agents_optional)}
                  </span>
                </div>

                {agentsQuery.isPending ? (
                  <div className="flex items-center gap-2 text-caption text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    {t(($) => $.community.loading_agents)}
                  </div>
                ) : activeAgents.length === 0 ? (
                  <p className="text-caption text-muted-foreground">
                    {t(($) => $.community.no_agents_available)}
                  </p>
                ) : (
                  <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                    {activeAgents.map((agent) => {
                      const checked = selectedAgentIds.includes(agent.id);
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          aria-pressed={checked}
                          onClick={() => toggleAgent(agent.id)}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption transition-colors",
                            checked
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {checked && <Check className="size-3" aria-hidden />}
                          <span className="max-w-36 truncate">{agent.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    className="flex-1"
                    disabled={submitting}
                    onClick={() => void handlePrimaryAction()}
                  >
                    {submitting && <Loader2 className="mr-1.5 size-4 animate-spin" />}
                    {primaryButtonLabel}
                  </Button>
                  {existingWorkspaceSkill && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => navigation.push(paths.skillDetail(existingWorkspaceSkill.id))}
                    >
                      {t(($) => $.market.open_created)}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* Name conflict resolution dialog: Reuse existing copy OR Rename & import */}
      <AlertDialog
        open={!!conflictDialog}
        onOpenChange={(open) => { if (!open) setConflictDialog(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.community.conflict_title)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.community.conflict_description, {
                name: conflictDialog?.existing.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="community-rename-input" className="text-caption">
              {t(($) => $.community.conflict_rename_label)}
            </Label>
            <Input
              id="community-rename-input"
              value={conflictDialog?.renameValue ?? ""}
              onChange={(e) =>
                setConflictDialog((prev) => (prev ? { ...prev, renameValue: e.target.value } : null))
              }
            />
          </div>
          <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
            <AlertDialogCancel>{t(($) => $.community.conflict_cancel)}</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              disabled={!conflictDialog?.renameValue.trim() || submitting}
              onClick={() => void handleRenameImport()}
            >
              {t(($) => $.community.conflict_rename_action)}
            </Button>
            <AlertDialogAction
              disabled={submitting}
              onClick={(e) => {
                e.preventDefault();
                void handleReuseExisting();
              }}
            >
              {selectedAgentIds.length > 0
                ? t(($) => $.community.conflict_reuse_and_assign, { count: selectedAgentIds.length })
                : t(($) => $.community.conflict_reuse_only)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
