"use client";
import { PageLoading } from "../../common/page-loading";

import { lazy, Suspense, useMemo, useState, useCallback, useRef, useEffect, useId } from "react";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { AlertCircle, Bookmark, Check, ChevronRight, Link2, MoreHorizontal, PanelRight, Trash2, UserMinus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { toast } from "sonner";
import type { ProjectStatus, ProjectPriority, ProjectRiskSignal } from "@multica/core/types";
import { useAuthStore } from "@multica/core/auth";
import { useConfigStore } from "@multica/core/config";
import { ApiError, errorCode } from "@multica/core/api";
import { projectDetailOptions } from "@multica/core/projects/queries";
import { useUpdateProject, useDeleteProject } from "@multica/core/projects/mutations";
import { pinListOptions } from "@multica/core/pins";
import { useCreatePin, useDeletePin } from "@multica/core/pins";
import { memberListOptions, agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssuesScope } from "@multica/core/issues/stores";
import { useRecentContextStore } from "@multica/core/chat";
import { useWorkspacePaths } from "@multica/core/paths";
import { useSourceCodeStore } from "@multica/core/source-code/store";
import { useActorName } from "@multica/core/workspace/hooks";
import { PROJECT_STATUS_ORDER, PROJECT_STATUS_CONFIG, PROJECT_PRIORITY_ORDER } from "@multica/core/projects/config";
import { projectCapabilitiesOptions, projectOverviewOptions, projectDeleteImpactOptions, useProjectAccessStore } from "@multica/core/projects";
import { useProjectPropertyEditor } from "./project-property-recovery";
import { ProjectDescription } from "./project-description";
import { ManagedKnowledgePanel } from "../../collaboration/knowledge-panel";
import { ProjectKnowledgePolicy } from "./project-knowledge-policy";
import { ProjectOverviewPanel, ProjectAcceptance } from "./project-overview";
import { ProjectRiskIssues } from "./project-risk-issues";
import { useProjectAccessGuard } from "./use-project-access-guard";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { getProjectIssueMetrics } from "./project-issue-metrics";
import { ActorAvatar } from "../../common/actor-avatar";
import { currentPath, useNavigation } from "../../navigation";
import { sourceLinkSelection } from "../../source-code/source-link";
import { TitleEditor } from "../../editor";
import { PriorityIcon } from "../../issues/components/priority-icon";
import { ProjectResourcesSection } from "./project-resources-section";
import { ProjectSquadSection } from "./project-squad-section";
import { ProjectAutomationsSection } from "./project-automations-section";
import { ProjectStartDatePicker } from "./project-start-date-picker";
import { ProjectDueDatePicker } from "./project-due-date-picker";
import { ProjectIssueSurface } from "./project-issue-surface";
import type { IssueCreateDefaults } from "../../issues/surface/types";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Button } from "@multica/ui/components/ui/button";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@multica/ui/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@multica/ui/components/ui/sheet";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@multica/ui/components/ui/popover";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@multica/ui/components/ui/tooltip";
import { ProjectIcon } from "./project-icon";
import { ProjectIconPicker } from "./project-icon-picker";
import { BreadcrumbHeader } from "../../layout/breadcrumb-header";
import { CollectionPageState } from "../../layout/collection-page";
import {
  AnimatedRightSidebar,
  getAnimatedRightSidebarInitialOpen,
  rightSidebarPanelMotionProps,
  useAnimatedRightSidebarState,
  useRightSidebarShortcut,
} from "../../layout/animated-right-sidebar";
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
import { useT } from "../../i18n";
import { useProjectStatusLabels, useProjectPriorityLabels } from "./labels";
import { matchesPinyin } from "../../editor/extensions/pinyin-match";

const ProjectSource = lazy(() => import("../../source-code/project-source"));

// ---------------------------------------------------------------------------
// Property row — sidebar property display
// ---------------------------------------------------------------------------

function PropRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 rounded-md px-2 -mx-2 hover:bg-accent/50 transition-colors">
      <span className="w-16 shrink-0 text-caption text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-caption truncate">
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProjectDetail
// ---------------------------------------------------------------------------

export function ProjectDetail({ projectId, initialSection }: { projectId: string; initialSection?: "code" }) {
  const { t } = useT("projects");
  const statusLabels = useProjectStatusLabels();
  const priorityLabels = useProjectPriorityLabels();
  const wsId = useWorkspaceId();
  const wsPaths = useWorkspacePaths();
  const router = useNavigation();
  const userId = useAuthStore((s) => s.user?.id);
  const legacyKnowledgeAutoEnabled = useConfigStore((s) => s.legacyCollabKnowledgeAutomationEnabled);
  const { data: project, isLoading, error: projectError, refetch: refetchProject, isFetching: projectFetching } = useQuery(projectDetailOptions(wsId, projectId));
  const capabilities = useQuery(projectCapabilitiesOptions(wsId));
  const [accessLost, setAccessLost] = useState(false);
  const deletedTexts = useProjectAccessStore((state) => state.deleted[JSON.stringify([wsId, projectId])]);
  const revoked = useProjectAccessStore((state) => state.denied[JSON.stringify([wsId, "*"])] || state.denied[JSON.stringify([wsId, projectId])]);
  const hideProtected = useCallback(() => setAccessLost(true), []);
  useProjectAccessGuard(projectError ?? capabilities.error, wsId, projectId, hideProtected);
  const [completing, setCompleting] = useState(false);
  const [completionReason, setCompletionReason] = useState("");
  const completionOverview = useQuery({ ...projectOverviewOptions(wsId, projectId), enabled: completing && capabilities.data?.overview === true });
  const requested = router.searchParams?.get("section");
  const section = initialSection ?? (requested === "settings" || requested === "issues"
    ? requested
    : capabilities.data?.overview === true ? "overview" : "issues");
  const showSidebar = section === "overview" || section === "issues";
  const riskParam = router.searchParams?.get("risk");
  const riskSignal = ["blocked", "overdue", "unassigned", "in_review"].includes(riskParam ?? "") ? riskParam as ProjectRiskSignal : undefined;
  const goOverview = () => router.push(wsPaths.projectDetail(projectId, "overview"));

  const recordRecentContext = useRecentContextStore((s) => s.recordVisit);
  useEffect(() => {
    if (project) {
      recordRecentContext(wsId, {
        type: "project",
        id: project.id,
        label: project.title,
        subtitle: project.description ?? undefined,
        icon: project.icon,
        projectStatus: project.status,
      });
    }
  }, [project?.id, project?.title, project?.description, project?.icon, project?.status, recordRecentContext, wsId]);
  const issueTab = useIssuesScope(`project:${projectId}`);
  const issueScope = useMemo(
    () => ({ type: "project" as const, projectId, actorKind: issueTab }),
    [projectId, issueTab],
  );
  const { data: members = [], isPending: membersPending, isError: membersError } = useQuery(memberListOptions(wsId));
  const { data: agents = [], isPending: agentsPending, isError: agentsError } = useQuery(agentListOptions(wsId));
  const { data: squads = [], isPending: squadsPending, isError: squadsError } = useQuery(squadListOptions(wsId));
  const projectCreateDefaults = useMemo<IssueCreateDefaults | undefined>(() => {
    const config = project?.execution_squad;
    if (config?.state !== "configured" || !config.squad_id || membersPending || agentsPending || squadsPending || membersError || agentsError || squadsError) return undefined;
    const squad = squads.find((item) => item.id === config.squad_id && item.workspace_id === wsId && !item.archived_at);
    const leader = agents.find((item) => item.id === squad?.leader_id && item.workspace_id === wsId && !item.archived_at);
    if (!squad || !leader || !canAssignAgentToIssue(leader, {
      userId: userId ?? null,
      role: members.find((member) => member.user_id === userId)?.role ?? null,
    }).allowed) return undefined;
    return { assignee_type: "squad", assignee_id: squad.id, status: "todo" };
  }, [project?.execution_squad, wsId, userId, members, agents, squads, membersPending, agentsPending, squadsPending, membersError, agentsError, squadsError]);
  const { getActorName } = useActorName();
  const updateProject = useUpdateProject();
  const propertyEditor = useProjectPropertyEditor(project);
  const deleteProject = useDeleteProject();
  const { data: pinnedItems = [] } = useQuery({
    ...pinListOptions(wsId, userId ?? ""),
    enabled: !!userId,
  });
  const isPinned = pinnedItems.some((p) => p.item_type === "project" && p.item_id === projectId);
  const isWorkspaceAdmin = useMemo(() => {
    if (!userId) return false;
    const me = members.find((m) => m.user_id === userId);
    return me?.role === "owner" || me?.role === "admin";
  }, [members, userId]);
  const createPin = useCreatePin();
  const deletePinMut = useDeletePin();
  const isMobile = useIsMobile();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const deleteImpact = useQuery({ ...projectDeleteImpactOptions(wsId, projectId), enabled: deleteDialogOpen && capabilities.data?.description_cas === true });
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [progressOpen, setProgressOpen] = useState(true);
  const [descriptionOpen, setDescriptionOpen] = useState(true);
  const propertiesId = useId();
  const progressId = useId();
  const descriptionId = useId();

  // Sidebar panel
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_project_detail_layout",
  });
  const sidebarRef = usePanelRef();
  const rightSidebarShortcutTargetRef = useRef<HTMLDivElement | null>(null);
  const rightSidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const desktopSidebarInitialOpen = getAnimatedRightSidebarInitialOpen(
    true,
    defaultLayout,
  );
  // Desktop and mobile sidebar state must be separate. A single state defaulting
  // to `true` made the mobile <Sheet> mount in the open position on first render
  // (after `useIsMobile()` flipped from false→true), briefly covering the page
  // with its modal backdrop and locking scroll — leaving the page unresponsive.
  const {
    open: desktopSidebarOpen,
    visualOpen: desktopSidebarVisualOpen,
    motionEnabled: desktopSidebarMotionEnabled,
    beginToggle: beginDesktopSidebarToggle,
    handleResize: handleDesktopSidebarResize,
  } = useAnimatedRightSidebarState(desktopSidebarInitialOpen);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const sidebarOpen = isMobile ? mobileSidebarOpen : desktopSidebarOpen;

  useEffect(() => {
    if (isMobile) {
      setMobileSidebarOpen(false);
    }
  }, [isMobile]);

  const handleToggleSidebar = useCallback(() => {
    if (isMobile) {
      setMobileSidebarOpen((open) => !open);
      return;
    }

    const panel = sidebarRef.current;
    if (!panel) return;
    const nextOpen = panel.isCollapsed();
    beginDesktopSidebarToggle(nextOpen);
    window.requestAnimationFrame(() => {
      if (nextOpen) panel.expand();
      else panel.collapse();
    });
  }, [beginDesktopSidebarToggle, isMobile, sidebarRef]);

  useRightSidebarShortcut(rightSidebarShortcutTargetRef, handleToggleSidebar);

  // Lead popover
  const [leadOpen, setLeadOpen] = useState(false);
  const [leadFilter, setLeadFilter] = useState("");
  const leadQuery = leadFilter.toLowerCase();
  const filteredMembers = members.filter((m) => m.name.toLowerCase().includes(leadQuery) || matchesPinyin(m.name, leadQuery));
  const filteredAgents = agents.filter((a) => !a.archived_at && (a.name.toLowerCase().includes(leadQuery) || matchesPinyin(a.name, leadQuery)));

  const handleUpdateField = useCallback(
    (data: Parameters<typeof updateProject.mutate>[0] extends { id: string } & infer R ? R : never) => {
      if (!project) return;
      if (data.status === "completed" && project.status !== "completed" && capabilities.data?.overview === true) { setCompleting(true); return; }
      propertyEditor.send(data);
    },
    [project, propertyEditor, capabilities.data?.overview],
  );

  const handleDelete = useCallback(() => {
    if (!project) return;
    deleteProject.mutate(project.id, {
      onError: (error) => {
        if (error instanceof ApiError && !error.isStaleAuthResponse && error.status === 409 && errorCode(error) === "stage_policy_exit_required") {
          toast.error(t(($) => $.delete_dialog.stage_policy_exit_required));
        }
      },
      onSuccess: () => {
        toast.success(t(($) => $.detail.toast_project_deleted));
        router.push(wsPaths.projects());
      },
    });
  }, [project, deleteProject, router, wsPaths, t]);

  if (accessLost || revoked) return <div role="alert" className="p-6 text-muted-foreground">{t(($) => $.management.permission_lost)}</div>;
  if (deletedTexts) return <div className="mx-auto max-w-3xl space-y-4 p-6"><h1 className="text-title font-medium">{t(($) => $.management.project_deleted)}</h1><p className="text-caption text-muted-foreground">{t(($) => $.management.deleted_copy_hint)}</p>
    {deletedTexts.map((text, index) => <div key={index} className="space-y-2"><Textarea readOnly aria-label={t(($) => $.management.unsent_text)} value={text} /><Button variant="outline" onClick={() => void copyText(text)}>{t(($) => $.management.copy_text)}</Button></div>)}
  </div>;

  if (isLoading) {
    return (
      <PageLoading label={t(($) => $.management.loading)}>
        <div className="mx-auto w-full max-w-4xl px-8 py-10 space-y-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-96" />
          <Skeleton className="h-40 w-full mt-8" />
        </div>
      </PageLoading>
    );
  }

  if (projectError instanceof ApiError && projectError.status === 404) {
    return <div className="flex items-center justify-center h-full text-muted-foreground">{t(($) => $.detail.not_found)}</div>;
  }

  if (!project) {
    return (
      <CollectionPageState
        icon={AlertCircle}
        role="alert"
        title={t(($) => $.detail.load_error)}
        actions={
          <Button variant="outline" size="sm" disabled={projectFetching} onClick={() => void refetchProject()}>
            {t(($) => $.management.retry)}
          </Button>
        }
      />
    );
  }

  const issueMetrics = getProjectIssueMetrics(project);
  const sourceKey = `project:${wsId}:${project.id}`;
  const statusCfg = PROJECT_STATUS_CONFIG[project.status] ?? PROJECT_STATUS_CONFIG.planned;

  const sidebarContent = (
    <div className="space-y-5">
      {/* Icon + Title */}
      <div>
        <Popover open={iconPickerOpen} onOpenChange={setIconPickerOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                className="text-display-sm cursor-pointer rounded-lg p-1 -ml-1 hover:bg-accent/60 transition-colors"
                title={t(($) => $.detail.icon_tooltip)}
              >
                <ProjectIcon project={project} size="lg" />
              </button>
            }
          />
          <PopoverContent align="start" className="w-auto p-0">
            <ProjectIconPicker
              value={project.icon}
              onSelect={(icon) => {
                handleUpdateField({ icon });
                setIconPickerOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
        <TitleEditor
          key={`title-${projectId}`}
          defaultValue={project.title}
          placeholder={t(($) => $.detail.title_placeholder)}
          className="mt-2 w-full text-title-sm font-semibold leading-snug tracking-tight"
          onBlur={(value) => {
            const trimmed = value.trim();
            if (trimmed && trimmed !== project.title) handleUpdateField({ title: trimmed });
          }}
        />
      </div>

      {/* Properties */}
      <div>
        <button
          type="button"
          className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-caption font-medium transition-colors mb-2 hover:bg-accent/70 ${propertiesOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
          onClick={() => setPropertiesOpen(!propertiesOpen)}
          aria-expanded={propertiesOpen}
          aria-controls={propertiesId}
        >
          {t(($) => $.detail.section_properties)}
          <ChevronRight className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${propertiesOpen ? "rotate-90" : ""}`} />
        </button>
        <div id={propertiesId} hidden={!propertiesOpen} className="space-y-0.5 pl-2">
          <PropRow label={t(($) => $.table.status)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button type="button" className="inline-flex items-center gap-1.5 text-caption hover:text-foreground transition-colors">
                    <span className={cn("size-2 rounded-full", statusCfg.dotColor)} />
                    <span>{statusLabels[project.status]}</span>
                  </button>
                }
              />
              <DropdownMenuContent align="start" className="w-44">
                {PROJECT_STATUS_ORDER.map((s) => (
                  <DropdownMenuItem key={s} onClick={() => handleUpdateField({ status: s as ProjectStatus })}>
                    <span className={cn("size-2 rounded-full", PROJECT_STATUS_CONFIG[s].dotColor)} />
                    <span>{statusLabels[s]}</span>
                    {s === project.status && <Check className="ml-auto h-3.5 w-3.5" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </PropRow>
          <PropRow label={t(($) => $.table.priority)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button type="button" className="inline-flex items-center gap-1.5 text-caption hover:text-foreground transition-colors">
                    <PriorityIcon priority={project.priority} />
                    <span>{priorityLabels[project.priority]}</span>
                  </button>
                }
              />
              <DropdownMenuContent align="start" className="w-44">
                {PROJECT_PRIORITY_ORDER.map((p) => (
                  <DropdownMenuItem key={p} onClick={() => handleUpdateField({ priority: p as ProjectPriority })}>
                    <PriorityIcon priority={p} />
                    <span>{priorityLabels[p]}</span>
                    {p === project.priority && <Check className="ml-auto h-3.5 w-3.5" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </PropRow>
          <PropRow label={t(($) => $.table.lead)}>
            <Popover open={leadOpen} onOpenChange={(v) => { setLeadOpen(v); if (!v) setLeadFilter(""); }}>
              <PopoverTrigger
                render={
                  <button type="button" className="inline-flex items-center gap-1.5 text-caption hover:text-foreground transition-colors">
                    {project.lead_type && project.lead_id ? (
                      <>
                        <ActorAvatar actorType={project.lead_type} actorId={project.lead_id} size="sm" enableHoverCard showStatusDot />
                        <span className="cursor-pointer">{getActorName(project.lead_type, project.lead_id)}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">{t(($) => $.lead.no_lead)}</span>
                    )}
                  </button>
                }
              />
              <PopoverContent align="start" className="w-52 p-0">
                <div className="px-2 py-1.5 border-b">
                  <input
                    type="text"
                    value={leadFilter}
                    onChange={(e) => setLeadFilter(e.target.value)}
                    placeholder={t(($) => $.lead.assign_placeholder)}
                    className="w-full bg-transparent text-body placeholder:text-muted-foreground outline-none"
                  />
                </div>
                <div className="p-1 max-h-60 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => { handleUpdateField({ lead_type: null, lead_id: null }); setLeadOpen(false); }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-accent transition-colors"
                  >
                    <UserMinus className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-muted-foreground">{t(($) => $.lead.no_lead)}</span>
                  </button>
                  {filteredMembers.length > 0 && (
                    <>
                      <div className="px-2 pt-2 pb-1 text-caption font-medium text-muted-foreground uppercase tracking-wider">{t(($) => $.lead.members_group)}</div>
                      {filteredMembers.map((m) => (
                        <button
                          type="button"
                          key={m.user_id}
                          onClick={() => { handleUpdateField({ lead_type: "member", lead_id: m.user_id }); setLeadOpen(false); }}
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-accent transition-colors"
                        >
                          <ActorAvatar actorType="member" actorId={m.user_id} size="sm" />
                          <span>{m.name}</span>
                        </button>
                      ))}
                    </>
                  )}
                  {filteredAgents.length > 0 && (
                    <>
                      <div className="px-2 pt-2 pb-1 text-caption font-medium text-muted-foreground uppercase tracking-wider">{t(($) => $.lead.agents_group)}</div>
                      {filteredAgents.map((a) => (
                        <button
                          type="button"
                          key={a.id}
                          onClick={() => { handleUpdateField({ lead_type: "agent", lead_id: a.id }); setLeadOpen(false); }}
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-accent transition-colors"
                        >
                          <ActorAvatar actorType="agent" actorId={a.id} size="sm" showStatusDot />
                          <span>{a.name}</span>
                        </button>
                      ))}
                    </>
                  )}
                  {filteredMembers.length === 0 && filteredAgents.length === 0 && leadFilter && (
                    <div className="px-2 py-3 text-center text-body text-muted-foreground">{t(($) => $.lead.no_results)}</div>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          </PropRow>
          <PropRow label={t(($) => $.detail.prop_start_date)}>
            <ProjectStartDatePicker startDate={project.start_date} onUpdate={handleUpdateField} />
          </PropRow>
          <PropRow label={t(($) => $.detail.prop_due_date)}>
            <ProjectDueDatePicker dueDate={project.due_date} onUpdate={handleUpdateField} />
          </PropRow>
        </div>
      </div>

      {/* Progress */}
      {issueMetrics.totalCount > 0 && (() => {
        const pct = Math.round((issueMetrics.closedCount / issueMetrics.totalCount) * 100);
        return (
          <div>
            <button
              type="button"
              className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-caption font-medium transition-colors mb-2 hover:bg-accent/70 ${progressOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => setProgressOpen(!progressOpen)}
              aria-expanded={progressOpen}
              aria-controls={progressId}
            >
              {t(($) => $.detail.section_progress)}
              <ChevronRight className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${progressOpen ? "rotate-90" : ""}`} />
            </button>
            <div id={progressId} hidden={!progressOpen}>
            <div className="pl-2 flex items-center gap-3">
              <div className="relative h-2 flex-1 rounded-full bg-muted overflow-hidden">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="text-caption text-muted-foreground tabular-nums shrink-0">
                {issueMetrics.closedCount}/{issueMetrics.totalCount}
              </span>
            </div>
            </div>
          </div>
        );
      })()}

      {/* Description */}
      <div>
        <button
          type="button"
          className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-caption font-medium transition-colors mb-2 hover:bg-accent/70 ${descriptionOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
          onClick={() => setDescriptionOpen(!descriptionOpen)}
          aria-expanded={descriptionOpen}
          aria-controls={descriptionId}
        >
          {t(($) => $.detail.section_description)}
          <ChevronRight className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${descriptionOpen ? "rotate-90" : ""}`} />
        </button>
        <div id={descriptionId} hidden={!descriptionOpen} className="pl-2">
          <ProjectDescription key={project.id} project={project} supported={capabilities.data?.description_cas === true} isVisible={descriptionOpen && (sidebarOpen || section === "settings")} />
          <p className="mt-1 px-2 text-caption text-muted-foreground">
            {t(($) => $.detail.description_hint)}
          </p>
        </div>
      </div>

      {/* Resources */}
      <ManagedKnowledgePanel workspaceId={wsId} projectId={project.id} />
      {legacyKnowledgeAutoEnabled && <ProjectKnowledgePolicy workspaceId={wsId} projectId={project.id} />}
      {showSidebar && <ProjectResourcesSection projectId={projectId} />}
      <ProjectAutomationsSection projectId={project.id} defaultSquadId={project.execution_squad?.squad_id ?? null} />
    </div>
  );

  return (
    <>
    <ResizablePanelGroup orientation="horizontal" className="flex-1 min-h-0" defaultLayout={showSidebar ? defaultLayout : undefined} onLayoutChanged={showSidebar ? onLayoutChanged : undefined}>
      <ResizablePanel id="content" minSize="50%">
        <div ref={showSidebar ? rightSidebarShortcutTargetRef : null} className="flex h-full min-w-0 flex-col">
          <BreadcrumbHeader
            segments={[{ href: wsPaths.projects(), label: t(($) => $.detail.breadcrumb_fallback) }]}
            leaf={<span className="truncate font-medium text-foreground">{project.title}</span>}
            actions={
              <>
              {projectFetching && <PageLoading compact label={t(($) => $.management.loading)} />}
              <Button
                variant="ghost"
                size="icon-sm"
                className={cn("text-muted-foreground", isPinned && "text-foreground")}
                title={isPinned ? t(($) => $.detail.unpin_tooltip) : t(($) => $.detail.pin_tooltip)}
                onClick={() => {
                  if (isPinned) {
                    deletePinMut.mutate({ itemType: "project", itemId: projectId });
                  } else {
                    createPin.mutate({ item_type: "project", item_id: projectId });
                  }
                }}
              >
                <Bookmark className={cn(isPinned && "fill-current")} />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="ghost" size="icon-sm" aria-label={t(($) => $.page.row_menu)} className="text-muted-foreground">
                      <MoreHorizontal />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-auto">
                  <DropdownMenuItem onClick={() => {
                    const path = section === "code"
                      ? wsPaths.projectCode(project.id, sourceLinkSelection(useSourceCodeStore.getState().scopes[sourceKey]))
                      : currentPath(router);
                    void copyText(router.getShareableUrl(path)).then((ok) => {
                      if (ok) toast.success(t(($) => $.detail.toast_link_copied));
                    });
                  }}>
                    <Link2 className="h-3.5 w-3.5" />
                    {t(($) => $.detail.copy_link)}
                  </DropdownMenuItem>
                  {isWorkspaceAdmin && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setDeleteDialogOpen(true)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t(($) => $.detail.delete_action)}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              {showSidebar && <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      ref={rightSidebarToggleRef}
                      variant={sidebarOpen ? "secondary" : "ghost"}
                      size="icon-sm"
                      aria-label={t(($) => $.detail.sidebar_tooltip)}
                      className={sidebarOpen ? "" : "text-muted-foreground"}
                      onClick={handleToggleSidebar}
                    >
                      <PanelRight />
                    </Button>
                  }
                />
                <TooltipContent side="bottom">{t(($) => $.detail.sidebar_tooltip)}</TooltipContent>
              </Tooltip>}
              </>
            }
          />

          {projectError && (
            <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-caption text-muted-foreground">
              <span>{t(($) => $.detail.refresh_error)}</span>
              <Button variant="outline" size="sm" disabled={projectFetching} onClick={() => void refetchProject()}>
                {t(($) => $.management.retry)}
              </Button>
            </div>
          )}
          {showSidebar && <ProjectSquadSection key={`squad:${project.id}`} project={project} />}
          <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-2">
            {capabilities.data?.overview === true && <Button size="sm" variant={section === "overview" ? "secondary" : "ghost"} onClick={goOverview}>{t(($) => $.management.overview)}</Button>}
            <Button size="sm" variant={section === "issues" ? "secondary" : "ghost"} onClick={() => router.push(wsPaths.projectDetail(projectId, "issues"))}>{t(($) => $.management.issues)}</Button>
            <Button size="sm" variant={section === "code" ? "secondary" : "ghost"} aria-current={section === "code" ? "page" : undefined} onClick={() => router.push(wsPaths.projectCode(projectId))}>{t(($) => $.sourceCode.tab)}</Button>
            <Button size="sm" variant={section === "settings" ? "secondary" : "ghost"} aria-current={section === "settings" ? "page" : undefined} onClick={() => router.push(wsPaths.projectDetail(projectId, "settings"))}>{t(($) => $.sourceCode.settings)}</Button>
          </div>
          {capabilities.error && <div role="alert" className="px-4 py-2 text-caption text-destructive">{t(($) => $.management.load_error)} <Button size="sm" variant="ghost" onClick={() => void capabilities.refetch()}>{t(($) => $.management.retry)}</Button></div>}
          {capabilities.data === null && <p className="px-4 py-2 text-caption text-muted-foreground">{t(($) => $.management.unsupported)}</p>}
          {section === "code" && (
            <Suspense fallback={<Skeleton className="min-h-0 flex-1" />}>
              <ProjectSource projectId={project.id} projectName={project.title} scopeKey={sourceKey} />
            </Suspense>
          )}
          {section === "settings" && (
            <section aria-label={t(($) => $.sourceCode.settings)} className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-3xl space-y-5 px-6 py-5">
                <ProjectResourcesSection projectId={projectId} />
                <ProjectSquadSection project={project} />
                {sidebarContent}
              </div>
            </section>
          )}
          {section === "overview" && (riskSignal ? <ProjectRiskIssues key={`${project.id}:${riskSignal}`} project={project} signal={riskSignal} version={router.searchParams?.get("version") ?? undefined} onBack={goOverview} onProtectedError={hideProtected} />
            : <ProjectOverviewPanel key={`${wsId}:${project.id}`} targetUpdateId={router.searchParams?.get("update") ?? undefined} project={project} updatesSupported={capabilities.data?.updates === true} onProtectedError={hideProtected}
                onRisk={(signal, version) => router.push(wsPaths.projectDetail(projectId, "overview", signal, version))} />)}
          {section === "issues" && <ProjectIssueSurface key={project.id} project={project} scope={issueScope} fallbackCreateDefaults={projectCreateDefaults} />}
          </div>
        </ResizablePanel>
        {showSidebar && !isMobile && <ResizableHandle />}
        {showSidebar && !isMobile && (
        <ResizablePanel
          id="sidebar"
          {...rightSidebarPanelMotionProps}
          data-right-sidebar-motion={desktopSidebarMotionEnabled ? "enabled" : undefined}
          defaultSize={desktopSidebarOpen ? 320 : 0}
          minSize={260}
          maxSize={420}
          collapsible
          groupResizeBehavior="preserve-pixel-size"
          panelRef={sidebarRef}
          onResize={handleDesktopSidebarResize}
        >
          <AnimatedRightSidebar open={desktopSidebarVisualOpen} motionEnabled={desktopSidebarMotionEnabled} returnFocusRef={rightSidebarToggleRef}>
            {sidebarContent}
          </AnimatedRightSidebar>
        </ResizablePanel>
        )}
        {showSidebar && isMobile && (
          <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
            <SheetContent side="right" className="w-[320px] overflow-y-auto p-4 pt-16">
              <SheetTitle className="sr-only">{t(($) => $.detail.properties_title, { title: project.title })}</SheetTitle>
              {sidebarContent}
            </SheetContent>
          </Sheet>
        )}
      </ResizablePanelGroup>

      <AlertDialog open={completing} onOpenChange={setCompleting}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t(($) => $.management.complete_title)}</AlertDialogTitle>
        <AlertDialogDescription>{t(($) => $.management.complete_hint, { open: completionOverview.data?.statistics.counts.open ?? project.open_issue_count ?? t(($) => $.management.na), cancelled: completionOverview.data?.statistics.counts.cancelled ?? project.cancelled_issue_count ?? t(($) => $.management.na) })}</AlertDialogDescription></AlertDialogHeader>
        {completionOverview.data && <ProjectAcceptance overview={completionOverview.data} />}
        <label className="space-y-1 text-caption">{t(($) => $.management.complete_reason)}<Textarea value={completionReason} onChange={(event) => setCompletionReason(event.target.value)} /></label>
        {updateProject.error && <p role="alert" className="text-caption text-destructive">{updateProject.error.message}</p>}
        <AlertDialogFooter><AlertDialogCancel>{t(($) => $.management.cancel)}</AlertDialogCancel><Button variant="outline" onClick={() => { setCompleting(false); router.push(wsPaths.projectDetail(projectId, "issues")); }}>{t(($) => $.management.view_issues)}</Button>
          <Button disabled={updateProject.isPending} onClick={() => updateProject.mutate({ id: project.id, status: "completed", expected_revision: project.revision, status_reason: completionReason || null }, { onSuccess: () => setCompleting(false) })}>{t(($) => $.management.continue_complete)}</Button></AlertDialogFooter>
      </AlertDialogContent></AlertDialog>

      {propertyEditor.recovery}
      {/* Delete confirmation */}
      {isWorkspaceAdmin && (
        <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.delete_dialog.title)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => $.delete_dialog.description)}
                {deleteImpact.data && <span className="mt-2 block">{t(($) => $.management.delete_impact, { issues: deleteImpact.data.issue_count, updates: deleteImpact.data.update_count, resources: deleteImpact.data.resource_count, automations: deleteImpact.data.autopilot_count })}</span>}
                {deleteImpact.error && <span className="mt-2 block text-destructive">{deleteImpact.error.message}</span>}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.delete_dialog.cancel)}</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete} className="bg-destructive text-white hover:bg-destructive/90">
                {t(($) => $.delete_dialog.confirm)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
