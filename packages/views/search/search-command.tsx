"use client";

import { issueStatusCategory } from "@multica/core/issues";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Bot,
  Check,
  Clock,
  Copy,
  FileText,
  Hash,
  Inbox,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  SearchIcon,
  ListChevronsDownUp,
  ListChevronsUpDown,
  Monitor,
  Moon,
  Sun,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { Command as CommandPrimitive } from "cmdk";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  Agent,
  MemberWithUser,
  ProjectStatus,
  SearchIssueResult,
  SearchProjectResult,
  Workspace,
} from "@multica/core/types";
import { api, getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { partitionAggregatedSearchResults } from "@multica/core/search/cancelled-rank";
import {
  openCreateIssueWithPreference,
  selectRecentIssues,
  useCommentCollapseStore,
  useRecentIssuesStore,
  useResolvedExpandStore,
} from "@multica/core/issues/stores";
import { issueDetailOptions, issueTimelineOptions } from "@multica/core/issues/queries";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import {
  docsManifestOptions,
  docsSearchIndexOptions,
  manifestToSearchEntries,
  searchDocsIndex,
} from "@multica/core/docs";
import { iterationCapabilitiesOptions } from "@multica/core/iterations";
import { triageSettingsOptions } from "@multica/core/triage";
import {
  accountPath,
  inboxPath,
  knowledgePath,
  parseAccountPath,
  paths,
  useCurrentWorkspace,
  useHelpPaths,
  useWorkspaceSlug,
  WORKSPACE_PAGES,
} from "@multica/core/paths";
import type { WorkspacePageKey, WorkspacePaths } from "@multica/core/paths";
import { useModalStore } from "@multica/core/modals";
import { createShortcutChord } from "@multica/core/shortcuts";
import {
  agentListOptions,
  memberListOptions,
  workspaceListOptions,
} from "@multica/core/workspace/queries";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { PROJECT_STATUS_CONFIG } from "@multica/core/projects/config";
import { StatusIcon } from "../issues/components/status-icon";
import { resolvedThreadRootIds, rootCommentIds } from "../issues/components/thread-utils";
import { ProjectIcon } from "../projects/components/project-icon";
import { useProjectStatusLabels } from "../projects/components/labels";
import { routeIconForPath } from "../layout/route-icon-components";
import { ActorAvatar } from "../common/actor-avatar";
import { ShortcutKeycaps } from "../common/shortcut-keycaps";
import { WorkspaceAvatar } from "../workspace/workspace-avatar";
import { ActorAvatar as ActorAvatarBase } from "@multica/ui/components/common/actor-avatar";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@multica/ui/components/ui/dialog";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { copyText } from "@multica/ui/lib/clipboard";
import {
  currentPath,
  resolveClickIntent,
  useIntentNavigate,
  useNavigation,
  type LinkClickIntent,
} from "../navigation";
import { useT } from "../i18n";
import { HighlightText } from "./highlight-text";
import { useSearchStore } from "./search-store";
import {
  isPinyinMatcherLoaded,
  matchesPinyinLazy,
  preloadPinyinMatcher,
} from "./pinyin-lazy";
import {
  extractCachedIssues,
  extractCachedKnowledgeDocuments,
  extractCachedProjects,
  filterAgents,
  filterCachedIssues,
  filterCachedKnowledgeDocuments,
  filterCachedProjects,
  mergeById,
} from "./local-cache-search";

// Extra query aliases per workspace page, on top of the localized label.
// Declared as a total Record so adding a workspace page is a compile error
// until its keywords are filled in.
const PAGE_KEYWORDS: Record<WorkspacePageKey, string[]> = {
  iterations: ["iterations", "sprints", "cycles", "迭代", "周期"],
  triage: ["triage", "review", "分拣台", "审核"],
  inbox: ["inbox", "notifications", "收件箱", "通知"],
  chat: ["chat", "messages", "conversation", "聊天", "消息", "对话"],
  myIssues: ["my", "issues", "assigned", "mine", "我的", "任务"],
  issues: ["issues", "tasks", "bugs", "任务"],
  projects: ["projects", "kanban", "项目"],
  autopilots: ["autopilot", "autopilots", "automation", "schedule", "cron", "webhook", "自动化", "定时"],
  agents: ["agents", "bots", "ai", "智能体"],
  squads: ["squads", "teams", "小队", "AI小队", "团队"],
  usage: ["usage", "analytics", "stats", "metrics", "统计", "分析", "用量"],
  runtimes: ["runtimes", "environments", "machines", "运行时"],
  skills: ["skills", "library", "技能"],
  marketplace: ["marketplace", "market", "capabilities", "templates", "mcp", "skills", "能力市场", "市场", "模板"],
  mcp: ["mcp", "servers", "tools", "服务器", "工具"],
  docs: ["docs", "documentation", "help", "guide", "manual", "文档", "帮助", "指南"],
  changelog: ["changelog", "release", "updates", "变更说明", "更新", "変更履歴", "변경 내역"],
  settings: ["settings", "config", "preferences", "设置", "配置"],
};

// Inbox is routed directly to the unified account Inbox (`/account?view=inbox`)
// instead of `/:slug/inbox`, eliminating the LegacyInboxRoute redirect hop.
const WORKSPACE_NAV_PAGE_KEYS = (
  Object.keys(WORKSPACE_PAGES) as WorkspacePageKey[]
).filter((key) => key !== "inbox");

const EMPTY_MEMBERS: MemberWithUser[] = [];
const EMPTY_AGENTS: Agent[] = [];
const EMPTY_WORKSPACES: Workspace[] = [];
const SEARCH_DEBOUNCE_MS = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function safeInboxPath(workspaceId?: string | null): string {
  return inboxPath({
    workspaceId: workspaceId && UUID_RE.test(workspaceId) ? workspaceId : null,
  });
}

interface PalettePage {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
  keywords: string[];
}

type ThemeValue = "light" | "dark" | "system";

function memberInitials(name: string) {
  return name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

// Row matcher shared by the Pages and Commands groups.
// Keywords match by prefix, not substring, so an invisible synonym never
// hijacks a 1-letter query. Visible labels match anywhere and via pinyin.
function matchesRow(label: string, keywords: string[], query: string) {
  return (
    label.toLowerCase().includes(query) ||
    keywords.some((kw) => kw.startsWith(query)) ||
    matchesPinyinLazy(label, query)
  );
}

function matchesMember(member: MemberWithUser, query: string) {
  return (
    member.name.toLowerCase().includes(query) ||
    member.email.toLowerCase().includes(query) ||
    (query.length >= 3 && member.role.startsWith(query)) ||
    matchesPinyinLazy(member.name, query)
  );
}

function matchesWorkspace(workspace: Workspace, query: string) {
  const wantsAll =
    query.length >= 3 &&
    ("workspaces".startsWith(query) ||
      "switch".startsWith(query) ||
      "工作空间".startsWith(query));
  return (
    wantsAll ||
    workspace.name.toLowerCase().includes(query) ||
    workspace.slug.toLowerCase().includes(query) ||
    matchesPinyinLazy(workspace.name, query)
  );
}

function IssueAssigneeAvatar({
  assigneeType,
  assigneeId,
}: {
  assigneeType?: string | null;
  assigneeId?: string | null;
}) {
  if (!assigneeType || !assigneeId) return null;
  return (
    <ActorAvatar
      actorType={assigneeType}
      actorId={assigneeId}
      size="sm"
      profileLink={false}
      className="shrink-0"
    />
  );
}

function ProjectResultRow({
  project,
  query,
  disabled,
  onSelect,
}: {
  project: SearchProjectResult;
  query: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
}) {
  const projectStatusLabels = useProjectStatusLabels();
  const status = project.status as ProjectStatus;

  return (
    <CommandPrimitive.Item
      key={`project:${project.id}`}
      value={`project:${project.id}`}
      disabled={disabled}
      onSelect={onSelect}
      className="flex cursor-default select-none flex-col gap-1 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
    >
      <div className="flex items-center gap-2.5">
        <ProjectIcon project={project} size="md" />
        <span className="truncate">
          <HighlightText text={project.title} query={query} />
        </span>
        <span
          className={`ml-auto text-caption shrink-0 ${PROJECT_STATUS_CONFIG[status]?.color ?? "text-muted-foreground"}`}
        >
          {projectStatusLabels[status] ?? project.status}
        </span>
      </div>
      {project.match_source === "description" && project.matched_snippet && (
        <div className="flex items-start gap-2 pl-[26px]">
          <span className="text-caption text-muted-foreground truncate">
            <HighlightText text={project.matched_snippet} query={query} />
          </span>
        </div>
      )}
    </CommandPrimitive.Item>
  );
}

function IssueResultRow({
  issue,
  query,
  disabled,
  showAssignee = true,
  onSelect,
}: {
  issue: SearchIssueResult;
  query: string;
  disabled?: boolean;
  showAssignee?: boolean;
  onSelect: (value: string) => void;
}) {
  return (
    <CommandPrimitive.Item
      key={issue.id}
      value={issue.id}
      disabled={disabled}
      onSelect={onSelect}
      className="flex cursor-default select-none flex-col gap-1 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
    >
      <div className="flex items-center gap-2.5">
        <StatusIcon
          status={issue.status}
          category={issueStatusCategory(issue) ?? undefined}
          className="size-4 shrink-0"
        />
        <span className="text-caption text-muted-foreground shrink-0">
          {issue.identifier}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <HighlightText text={issue.title} query={query} />
        </span>
        {showAssignee ? (
          <IssueAssigneeAvatar
            assigneeType={issue.assignee_type}
            assigneeId={issue.assignee_id}
          />
        ) : null}
      </div>
      {issue.matched_description_snippet && (
        <div className="flex items-start gap-2 pl-[26px]">
          <FileText className="size-3 shrink-0 text-muted-foreground mt-0.5" />
          <span className="text-caption text-muted-foreground truncate">
            <HighlightText
              text={issue.matched_description_snippet}
              query={query}
            />
          </span>
        </div>
      )}
      {issue.matched_comment_snippet && (
        <div className="flex items-start gap-2 pl-[26px]">
          <MessageSquare className="size-3 shrink-0 text-muted-foreground mt-0.5" />
          <span className="text-caption text-muted-foreground truncate">
            <HighlightText text={issue.matched_comment_snippet} query={query} />
          </span>
        </div>
      )}
    </CommandPrimitive.Item>
  );
}

interface CommandItem {
  key: string;
  label: string;
  icon: LucideIcon;
  keywords: string[];
  trailing?: React.ReactNode;
  onSelect: () => void;
}

interface SearchResults {
  query: string;
  issues: SearchIssueResult[];
  projects: SearchProjectResult[];
  issuesFailed: boolean;
  projectsFailed: boolean;
}

const NO_RESULTS: SearchResults = {
  query: "",
  issues: [],
  projects: [],
  issuesFailed: false,
  projectsFailed: false,
};

const GROUP_CLASS =
  "p-2 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground";

export interface SearchCommandProps {
  /** Navigation preview workspace used when outside an active workspace route (e.g. /account). */
  navigationWorkspace?: Workspace | null;
  /** Platform workspace switcher callback (Web scope resume or Desktop switchWorkspace). */
  onWorkspaceSelect?: (slug: string) => void;
}

export function SearchCommand({
  navigationWorkspace,
  onWorkspaceSelect,
}: SearchCommandProps = {}) {
  const { t } = useT("search");
  const { t: tNav } = useT("layout");
  const activeWsId = useOptionalWorkspaceId();
  const activeSlug = useWorkspaceSlug();
  const activeWorkspace = useCurrentWorkspace();
  const targetWorkspace = activeWorkspace ?? navigationWorkspace ?? null;
  const targetSlug = activeSlug ?? targetWorkspace?.slug ?? null;
  const workspacePaths: WorkspacePaths | null = useMemo(
    () => (targetSlug ? paths.workspace(targetSlug) : null),
    [targetSlug],
  );
  const helpPaths = useHelpPaths();

  const navigation = useNavigation();
  const { pathname, searchParams, hash = "", getShareableUrl, replace } = navigation;
  const intentNavigate = useIntentNavigate();
  const open = useSearchStore((s) => s.open);
  const setOpen = useSearchStore((s) => s.setOpen);
  const queryClient = useQueryClient();

  // Lazily load pinyin-pro on first palette open so it never lands in the
  // initial Web/Desktop entry bundle.
  const [pinyinReady, setPinyinReady] = useState(() => isPinyinMatcherLoaded());
  useEffect(() => {
    if (!open || pinyinReady) return;
    let active = true;
    void preloadPinyinMatcher().then(() => {
      if (active && isPinyinMatcherLoaded()) setPinyinReady(true);
    });
    return () => {
      active = false;
    };
  }, [open, pinyinReady]);

  // Preserve `?openSearch=true` deep-link consumption for external links and
  // account-to-workspace search handoffs.
  const requestedSearch = searchParams.get("openSearch") === "true";
  const searchQuery = searchParams.toString();
  useEffect(() => {
    if (!requestedSearch) return;
    setOpen(true);
    const remaining = new URLSearchParams(searchQuery);
    remaining.delete("openSearch");
    const queryStr = remaining.toString();
    replace(`${pathname}${queryStr ? `?${queryStr}` : ""}${hash}`);
  }, [requestedSearch, searchQuery, pathname, hash, replace, setOpen]);

  // Workspace-scoped queries are strictly gated on `Boolean(activeWsId)` so
  // `/account` never fires workspace HTTP requests or leaks X-Workspace-ID.
  const { data: triageSettings } = useQuery({
    ...triageSettingsOptions(activeWsId ?? ""),
    enabled: Boolean(activeWsId),
  });
  const { data: iterationCapability } = useQuery({
    ...iterationCapabilitiesOptions(activeWsId ?? ""),
    enabled: Boolean(activeWsId),
  });
  const iterationSupported =
    Boolean(activeWsId) &&
    iterationCapability?.supported === true &&
    iterationCapability.manual === true;
  const triageEnabled =
    Boolean(activeWsId) &&
    triageSettings?.supported === true &&
    triageSettings.enabled === true;

  const { data: workspaces = EMPTY_WORKSPACES } = useQuery({
    ...workspaceListOptions(),
    enabled: open,
  });
  const { data: members = EMPTY_MEMBERS } = useQuery({
    ...memberListOptions(activeWsId ?? ""),
    enabled: Boolean(activeWsId),
  });
  const { data: agents = EMPTY_AGENTS } = useQuery({
    ...agentListOptions(activeWsId ?? ""),
    enabled: open && Boolean(activeWsId),
  });
  const docsSearchIndexQuery = useQuery(docsSearchIndexOptions(open));
  const docsManifestQuery = useQuery({
    ...docsManifestOptions(),
    enabled: open && docsSearchIndexQuery.isError,
  });

  const navPages = useMemo<PalettePage[]>(() => {
    const pages: PalettePage[] = [
      {
        id: "account:inbox",
        label: tNav(($) => $.nav.inbox),
        href: safeInboxPath(activeWsId),
        icon: Inbox,
        keywords: PAGE_KEYWORDS.inbox,
      },
      {
        id: "account:knowledge",
        label: tNav(($) => $.nav.knowledge),
        href: knowledgePath(),
        icon: BookOpen,
        keywords: ["knowledge", "notes", "wiki", "知识库", "笔记"],
      },
      {
        id: "account:collaboration-current",
        label: t(($) => $.collaboration.current),
        href: accountPath({ view: "current" }),
        icon: UsersRound,
        keywords: ["collaboration", "current", "handoff", "协作", "当前处理"],
      },
      {
        id: "account:collaboration-participating",
        label: t(($) => $.collaboration.participating),
        href: accountPath({ view: "participating" }),
        icon: UsersRound,
        keywords: ["collaboration", "participating", "协作", "我参与的"],
      },
    ];

    if (workspacePaths) {
      for (const key of WORKSPACE_NAV_PAGE_KEYS) {
        if (key === "triage" && !triageEnabled) continue;
        if (key === "iterations" && !iterationSupported) continue;
        const href = workspacePaths[key]();
        pages.push({
          id: `page:${key}`,
          label: tNav(($) => $.nav[WORKSPACE_PAGES[key].navKey]),
          href,
          icon: routeIconForPath(href),
          keywords: PAGE_KEYWORDS[key],
        });
      }
    }

    return pages;
  }, [activeWsId, workspacePaths, triageEnabled, iterationSupported, tNav, t]);

  const pendingIntentRef = useRef<LinkClickIntent>("push");
  const recordIntent = useCallback(
    (e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey">) => {
      pendingIntentRef.current = resolveClickIntent(e);
    },
    [],
  );
  const consumeIntent = useCallback(() => {
    const intent = pendingIntentRef.current;
    pendingIntentRef.current = "push";
    return intent;
  }, []);

  const recentItems = useRecentIssuesStore(selectRecentIssues(activeWsId ?? null));
  const { theme, setTheme } = useTheme();

  const recentDetailQueries = useQueries({
    queries:
      open && activeWsId
        ? recentItems.map((item) => issueDetailOptions(activeWsId, item.id))
        : [],
  });
  const recentIssues = useMemo(
    () => recentDetailQueries.flatMap((q) => (q.data ? [q.data] : [])),
    [recentDetailQueries],
  );

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults>(NO_RESULTS);
  const [isLoading, setIsLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Instant <5ms client-side snapshots from QueryClient cache (refreshed on open).
  const cachedIssues = useMemo(() => {
    if (!open) return [];
    const cacheWsId = activeWsId ?? navigationWorkspace?.id;
    return cacheWsId ? extractCachedIssues(queryClient, cacheWsId) : [];
  }, [open, activeWsId, navigationWorkspace?.id, queryClient]);

  const cachedProjects = useMemo(() => {
    if (!open || !activeWsId) return [];
    return extractCachedProjects(queryClient, activeWsId);
  }, [open, activeWsId, queryClient]);

  const cachedKnowledgeDocs = useMemo(() => {
    if (!open) return [];
    return extractCachedKnowledgeDocuments(queryClient);
  }, [open, queryClient]);

  const filteredWorkspaces = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || workspaces.length === 0) return [];
    return workspaces.filter((ws) => matchesWorkspace(ws, q));
    // pinyinReady triggers re-evaluation once the lazy pinyin chunk resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaces, query, pinyinReady]);

  const filteredPages = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return navPages.filter((page) => matchesRow(page.label, page.keywords, q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navPages, query, pinyinReady]);

  const filteredAgents = useMemo(() => {
    if (!activeWsId) return [];
    return filterAgents(agents, query, matchesPinyinLazy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId, agents, query, pinyinReady]);

  const [debouncedKnowledgeQuery, setDebouncedKnowledgeQuery] = useState("");
  useEffect(() => {
    if (!open) {
      setDebouncedKnowledgeQuery("");
      return;
    }
    const q = query.trim();
    if (!q) {
      setDebouncedKnowledgeQuery("");
      return;
    }
    const timer = window.setTimeout(
      () => setDebouncedKnowledgeQuery(q),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [open, query]);

  const { data: serverKnowledgeDocs = [] } = useQuery({
    queryKey: [
      "personal-knowledge",
      "documents",
      {
        status: "active",
        kind: "",
        scope: "all",
        source_workspace_id: "",
        folder_id: "",
        tag: "",
        q: debouncedKnowledgeQuery,
        limit: 8,
        offset: 0,
        include_content: false,
      },
    ] as const,
    queryFn: ({ signal }) =>
      api.listKnowledgeDocuments(
        {
          status: "active",
          q: debouncedKnowledgeQuery,
          include_content: false,
          limit: 8,
        },
        { signal },
      ),
    staleTime: 30_000,
    enabled:
      open &&
      debouncedKnowledgeQuery.length > 0 &&
      typeof api.listKnowledgeDocuments === "function",
  });

  const filteredKnowledgeDocs = useMemo(() => {
    const localHits = filterCachedKnowledgeDocuments(
      cachedKnowledgeDocs,
      query,
      matchesPinyinLazy,
    );
    const trimmed = query.trim();
    if (!trimmed) return localHits;
    if (debouncedKnowledgeQuery === trimmed && serverKnowledgeDocs.length > 0) {
      return mergeById(serverKnowledgeDocs, localHits).slice(0, 8);
    }
    return localHits;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    cachedKnowledgeDocs,
    debouncedKnowledgeQuery,
    query,
    pinyinReady,
    serverKnowledgeDocs,
  ]);

  const localIssueMatches = useMemo(() => {
    return filterCachedIssues(cachedIssues, query, matchesPinyinLazy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cachedIssues, query, pinyinReady]);

  const localProjectMatches = useMemo(() => {
    if (!activeWsId) return [];
    return filterCachedProjects(cachedProjects, query, matchesPinyinLazy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId, cachedProjects, query, pinyinReady]);

  // Detect if current route is an issue detail page — /{slug}/issues/{id}.
  const currentIssueId = useMemo(() => {
    if (!activeWsId) return null;
    const match = pathname.match(/\/issues\/([^/]+)$/);
    const raw = match?.[1];
    return raw ? decodeURIComponent(raw) : null;
  }, [activeWsId, pathname]);
  const { data: currentIssue = null } = useQuery({
    ...issueDetailOptions(activeWsId ?? "", currentIssueId ?? ""),
    enabled: Boolean(activeWsId && currentIssueId),
  });

  const handleCreateIssueFromPalette = useCallback(() => {
    if (activeWsId) {
      openCreateIssueWithPreference();
      setOpen(false);
      return;
    }
    if (!navigationWorkspace) return;
    const viewer = useAuthStore.getState?.();
    if (!viewer || viewer.status !== "authenticated" || !viewer.user) return;
    const client = getApi();
    const targetPath = paths.workspace(navigationWorkspace.slug).issues();
    useModalStore.getState().queueWorkspaceIssueCreation({
      api: client,
      sessionScope: client.getSessionScope(),
      userId: viewer.user.id,
      workspaceId: navigationWorkspace.id,
      workspaceSlug: navigationWorkspace.slug,
      originPath: currentPath(navigation),
      targetPath,
    });
    setOpen(false);
    intentNavigate(targetPath, "push");
  }, [activeWsId, navigationWorkspace, navigation, setOpen, intentNavigate]);

  const commands = useMemo<CommandItem[]>(() => {
    const activeThemeCheck = (value: ThemeValue) =>
      theme === value ? (
        <Check
          aria-label={t(($) => $.commands.current_theme_aria)}
          className="ml-auto size-4 shrink-0 text-muted-foreground"
        />
      ) : undefined;

    const items: CommandItem[] = [];

    if (activeWsId || navigationWorkspace) {
      items.push({
        key: "new-issue",
        label: t(($) => $.commands.new_issue),
        icon: Plus,
        keywords: ["new", "issue", "create", "add"],
        onSelect: handleCreateIssueFromPalette,
      });
    }

    if (activeWsId) {
      items.push({
        key: "new-project",
        label: t(($) => $.commands.new_project),
        icon: Plus,
        keywords: ["new", "project", "create", "add"],
        onSelect: () => {
          useModalStore.getState().open("create-project");
          setOpen(false);
        },
      });
    }

    if (activeWsId && currentIssueId && currentIssue) {
      const identifier = currentIssue.identifier;
      items.push(
        {
          key: "copy-issue-link",
          label: t(($) => $.commands.copy_issue_link),
          icon: Link2,
          keywords: ["copy", "link", "share", "url", identifier.toLowerCase()],
          onSelect: () => {
            let path = currentIssue.collaboration
              ? accountPath({ view: "participating", issueId: currentIssue.id })
              : pathname;
            if (currentIssue.collaboration && hash) {
              const destination = parseAccountPath(`${path}${hash}`);
              if (destination) path = accountPath(destination);
            }
            void copyText(getShareableUrl(path)).then((ok) => {
              if (ok) toast.success(t(($) => $.toast.link_copied));
            });
            setOpen(false);
          },
        },
        {
          key: "copy-issue-identifier",
          label: t(($) => $.commands.copy_identifier, { identifier }),
          icon: Copy,
          keywords: ["copy", "id", "identifier", identifier.toLowerCase()],
          onSelect: () => {
            void copyText(identifier).then((ok) => {
              if (ok)
                toast.success(t(($) => $.toast.copied_identifier, { identifier }));
            });
            setOpen(false);
          },
        },
        {
          key: "fold-all-comments",
          label: t(($) => $.commands.fold_all_comments),
          icon: ListChevronsDownUp,
          keywords: ["fold", "collapse", "comments", "收起", "折叠", "评论"],
          onSelect: () => {
            void queryClient
              .ensureQueryData(issueTimelineOptions(currentIssueId))
              .then((entries) => {
                useCommentCollapseStore
                  .getState()
                  .collapseAll(currentIssueId, rootCommentIds(entries));
                useResolvedExpandStore.getState().collapseAll(currentIssueId);
              })
              .catch(() => {});
            setOpen(false);
          },
        },
        {
          key: "unfold-all-comments",
          label: t(($) => $.commands.unfold_all_comments),
          icon: ListChevronsUpDown,
          keywords: ["unfold", "expand", "comments", "展开", "评论"],
          onSelect: () => {
            void queryClient
              .ensureQueryData(issueTimelineOptions(currentIssueId))
              .then((entries) => {
                useCommentCollapseStore.getState().expandAll(currentIssueId);
                useResolvedExpandStore
                  .getState()
                  .expandAll(currentIssueId, resolvedThreadRootIds(entries));
              })
              .catch(() => {});
            setOpen(false);
          },
        },
      );
    }

    items.push(
      {
        key: "theme-light",
        label: t(($) => $.commands.switch_to_light),
        icon: Sun,
        keywords: ["light", "theme", "appearance", "mode", "bright"],
        trailing: activeThemeCheck("light"),
        onSelect: () => {
          setTheme("light");
          setOpen(false);
        },
      },
      {
        key: "theme-dark",
        label: t(($) => $.commands.switch_to_dark),
        icon: Moon,
        keywords: ["dark", "theme", "appearance", "mode", "night"],
        trailing: activeThemeCheck("dark"),
        onSelect: () => {
          setTheme("dark");
          setOpen(false);
        },
      },
      {
        key: "theme-system",
        label: t(($) => $.commands.use_system_theme),
        icon: Monitor,
        keywords: ["system", "theme", "appearance", "mode", "auto"],
        trailing: activeThemeCheck("system"),
        onSelect: () => {
          setTheme("system");
          setOpen(false);
        },
      },
    );

    return items;
  }, [
    activeWsId,
    navigationWorkspace,
    handleCreateIssueFromPalette,
    currentIssue,
    currentIssueId,
    getShareableUrl,
    pathname,
    hash,
    queryClient,
    setOpen,
    setTheme,
    theme,
    t,
  ]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.filter((c) => c.key === "new-issue");
    return commands.filter((c) => matchesRow(c.label, c.keywords, q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commands, query, pinyinReady]);

  const filteredMembers = useMemo(() => {
    if (!activeWsId) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const wantsAllMembers =
      q.length >= 3 &&
      ("members".startsWith(q) ||
        "people".startsWith(q) ||
        "users".startsWith(q) ||
        "team".startsWith(q));
    return members
      .filter((member) => wantsAllMembers || matchesMember(member, q))
      .slice(0, 10);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId, members, query, pinyinReady]);

  const docsEntries = useMemo(() => {
    if (
      docsSearchIndexQuery.data &&
      docsSearchIndexQuery.data.entries.length > 0
    ) {
      return docsSearchIndexQuery.data.entries;
    }
    return manifestToSearchEntries(docsManifestQuery.data);
  }, [docsSearchIndexQuery.data, docsManifestQuery.data]);

  const docsSearch = useMemo(() => {
    const q = query.trim();
    if (!q || docsEntries.length === 0) {
      return { results: [], total: 0 };
    }
    const all = searchDocsIndex(docsEntries, q, {
      matchesPinyin: matchesPinyinLazy,
    });
    return {
      results: all.slice(0, 5),
      total: all.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docsEntries, query, pinyinReady]);

  const trimmedQuery = query.trim();
  const resultsAreStale = Boolean(activeWsId) && results.query !== trimmedQuery;
  const hasLocalWorkspaceMatches =
    localIssueMatches.length > 0 || localProjectMatches.length > 0;

  // In workspace mode:
  // - Once the server response matches `trimmedQuery`, merge server hits (first)
  //   with any extra cached items so nothing disappears.
  // - While server search is still in flight, immediately show fresh local
  //   cache hits (actionable!) if available; otherwise keep previous server rows
  //   disabled to prevent strobing.
  // In account mode (`!activeWsId`):
  // - Show read-only cached issues from `navigationWorkspace` when present.
  const effectiveIssues = useMemo(() => {
    if (!trimmedQuery) return [];
    if (!activeWsId) return localIssueMatches;
    if (!resultsAreStale) return mergeById(results.issues, localIssueMatches);
    if (hasLocalWorkspaceMatches) return localIssueMatches;
    return results.issues;
  }, [
    trimmedQuery,
    activeWsId,
    resultsAreStale,
    results.issues,
    localIssueMatches,
    hasLocalWorkspaceMatches,
  ]);

  const effectiveProjects = useMemo(() => {
    if (!trimmedQuery || !activeWsId) return [];
    if (!resultsAreStale) return mergeById(results.projects, localProjectMatches);
    if (hasLocalWorkspaceMatches) return localProjectMatches;
    return results.projects;
  }, [
    trimmedQuery,
    activeWsId,
    resultsAreStale,
    results.projects,
    localProjectMatches,
    hasLocalWorkspaceMatches,
  ]);

  const effectiveIssueProjectDisabled =
    Boolean(activeWsId) && resultsAreStale && !hasLocalWorkspaceMatches;
  const effectiveHighlightQuery = effectiveIssueProjectDisabled
    ? results.query
    : trimmedQuery;

  const hasAccountSearchHandoff = Boolean(
    !activeWsId && navigationWorkspace && trimmedQuery,
  );

  const hasResults =
    effectiveIssues.length > 0 ||
    effectiveProjects.length > 0 ||
    filteredMembers.length > 0 ||
    filteredAgents.length > 0 ||
    filteredKnowledgeDocs.length > 0 ||
    filteredWorkspaces.length > 0 ||
    docsSearch.results.length > 0 ||
    hasAccountSearchHandoff;

  const partitionedResults = useMemo(
    () =>
      partitionAggregatedSearchResults({
        issues: effectiveIssues,
        projects: effectiveProjects,
        query: effectiveHighlightQuery,
      }),
    [effectiveIssues, effectiveProjects, effectiveHighlightQuery],
  );

  // Close on single ESC — capture phase fires before base-ui Dialog's handlers
  useEffect(() => {
    if (!open) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", handleEsc, true);
    return () => document.removeEventListener("keydown", handleEsc, true);
  }, [open, setOpen]);

  // Cleanup debounce/abort on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  // Reset state when dialog closes
  useEffect(() => {
    if (!open) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
      setQuery("");
      setResults(NO_RESULTS);
      setIsLoading(false);
    }
  }, [open]);

  // Abort and drop server search results when the active workspace context changes
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();
    setResults(NO_RESULTS);
    setIsLoading(false);
  }, [activeWsId]);

  const search = useCallback(
    (q: string, retry?: SearchResults) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (abortRef.current) abortRef.current.abort();

      if (!q.trim() || !activeWsId) {
        setResults(NO_RESULTS);
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      debounceRef.current = setTimeout(async () => {
        const controller = new AbortController();
        abortRef.current = controller;
        const params = {
          q: q.trim(),
          include_closed: true,
          signal: controller.signal,
        };
        const [issues, projects] = await Promise.allSettled([
          retry && !retry.issuesFailed
            ? retry.issues
            : api
                .searchIssues({ ...params, limit: 20 })
                .then((response) => response.issues),
          retry && !retry.projectsFailed
            ? retry.projects
            : api
                .searchProjects({ ...params, limit: 10 })
                .then((response) => response.projects),
        ]);
        if (controller.signal.aborted) return;
        setResults({
          query: params.q,
          issues: issues.status === "fulfilled" ? issues.value : [],
          projects: projects.status === "fulfilled" ? projects.value : [],
          issuesFailed: issues.status === "rejected",
          projectsFailed: projects.status === "rejected",
        });
        setIsLoading(false);
      }, SEARCH_DEBOUNCE_MS);
    },
    [activeWsId],
  );

  const handleValueChange = useCallback(
    (value: string) => {
      setQuery(value);
      search(value);
    },
    [search],
  );

  const handleSelect = useCallback(
    (value: string) => {
      if (!workspacePaths) return;
      setOpen(false);
      const href = value.startsWith("project:")
        ? workspacePaths.projectDetail(value.slice(8))
        : workspacePaths.issueDetail(value);
      intentNavigate(href, consumeIntent());
    },
    [intentNavigate, consumeIntent, setOpen, workspacePaths],
  );

  const handlePageSelect = useCallback(
    (href: string) => {
      setOpen(false);
      intentNavigate(href, consumeIntent());
    },
    [intentNavigate, consumeIntent, setOpen],
  );

  const handleWorkspaceSwitch = useCallback(
    (slug: string) => {
      setOpen(false);
      useModalStore.getState().cancelWorkspaceIssueCreation();
      if (onWorkspaceSelect) {
        onWorkspaceSelect(slug);
      } else {
        intentNavigate(paths.workspace(slug).issues(), consumeIntent());
      }
    },
    [onWorkspaceSelect, intentNavigate, consumeIntent, setOpen],
  );

  const handleAgentSelect = useCallback(
    (agentId: string) => {
      if (!workspacePaths) return;
      setOpen(false);
      intentNavigate(workspacePaths.agentDetail(agentId), consumeIntent());
    },
    [intentNavigate, consumeIntent, setOpen, workspacePaths],
  );

  const handleAgentChatSelect = useCallback(
    (agentId: string) => {
      if (!workspacePaths) return;
      setOpen(false);
      intentNavigate(workspacePaths.chatWithAgent(agentId), consumeIntent());
    },
    [intentNavigate, consumeIntent, setOpen, workspacePaths],
  );

  const handleKnowledgeDocSelect = useCallback(
    (docId: string) => {
      setOpen(false);
      intentNavigate(knowledgePath({ knowledgeDocId: docId }), consumeIntent());
    },
    [intentNavigate, consumeIntent, setOpen],
  );

  const handleMemberSelect = useCallback(
    (userId: string) => {
      if (!workspacePaths) return;
      intentNavigate(workspacePaths.memberDetail(userId), consumeIntent());
      setOpen(false);
    },
    [intentNavigate, consumeIntent, setOpen, workspacePaths],
  );

  const handleDocSelect = useCallback(
    (slug: string, anchor: string | null) => {
      setOpen(false);
      intentNavigate(
        helpPaths.docsPage(slug, anchor ?? undefined),
        consumeIntent(),
      );
    },
    [intentNavigate, consumeIntent, setOpen, helpPaths],
  );

  const handleSearchInDocs = useCallback(() => {
    const q = query.trim();
    setOpen(false);
    const href = activeSlug
      ? q
        ? `${helpPaths.docs()}?q=${encodeURIComponent(q)}`
        : helpPaths.docs()
      : paths.account({ help: "docs", ...(q ? { helpQuery: q } : {}) });
    intentNavigate(href, consumeIntent());
  }, [query, activeSlug, setOpen, helpPaths, intentNavigate, consumeIntent]);

  const handleSearchInWorkspace = useCallback(() => {
    if (!navigationWorkspace) return;
    setOpen(false);
    intentNavigate(
      `${paths.workspace(navigationWorkspace.slug).issues()}?openSearch=true`,
      consumeIntent(),
    );
  }, [navigationWorkspace, setOpen, intentNavigate, consumeIntent]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        finalFocus={false}
        className="top-[20%] translate-y-0 overflow-hidden rounded-xl! p-0 sm:max-w-xl!"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t(($) => $.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.description)}</DialogDescription>
        </DialogHeader>
        <CommandPrimitive
          shouldFilter={false}
          onPointerDownCapture={recordIntent}
          onClickCapture={recordIntent}
          onKeyDownCapture={(e) => {
            if (e.key === "Enter") {
              recordIntent({
                button: 0,
                metaKey: e.metaKey,
                ctrlKey: e.ctrlKey,
                shiftKey: e.shiftKey,
              });
            }
          }}
          className="flex size-full flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground"
        >
          {/* Search input */}
          <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 pr-16">
            <SearchIcon className="size-5 shrink-0 text-muted-foreground" />
            <CommandPrimitive.Input
              placeholder={t(($) => $.placeholder)}
              value={query}
              onValueChange={handleValueChange}
              onKeyDown={(e) => {
                // cmdk's root handler intercepts Home/End for list navigation;
                // stop propagation so the browser moves the text caret instead.
                if (e.key === "Home" || e.key === "End") {
                  e.stopPropagation();
                }
              }}
              className="flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
            />
            <ShortcutKeycaps
              shortcut={createShortcutChord("Escape")}
              className="hidden shrink-0 sm:inline-flex"
            />
          </div>

          {activeWsId &&
            !resultsAreStale &&
            (results.issuesFailed || results.projectsFailed) && (
              <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-caption">
                <span role="status">
                  {results.issuesFailed && results.projectsFailed
                    ? t(($) => $.failure.both)
                    : results.issuesFailed
                      ? t(($) => $.failure.issues)
                      : t(($) => $.failure.projects)}
                </span>
                <button
                  type="button"
                  disabled={isLoading}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={() => search(query, results)}
                  className="shrink-0 rounded px-2 py-1 font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  {t(($) => $.failure.retry)}
                </button>
              </div>
            )}
          {/* Results list */}
          <CommandPrimitive.List className="min-h-0 max-h-[min(400px,50vh)] overflow-y-auto overflow-x-hidden group-data-[maximized=true]/popup:max-h-none group-data-[maximized=true]/popup:flex-1">
            {/* Switch Workspace section */}
            {filteredWorkspaces.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.workspaces)}
                className={GROUP_CLASS}
              >
                {filteredWorkspaces.map((ws) => {
                  const isCurrent = Boolean(activeWsId && ws.id === activeWsId);
                  return (
                    <CommandPrimitive.Item
                      key={`workspace:${ws.id}`}
                      value={`workspace:${ws.slug}`}
                      onSelect={() => handleWorkspaceSwitch(ws.slug)}
                      className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                    >
                      <WorkspaceAvatar
                        name={ws.name}
                        avatarUrl={ws.avatar_url}
                        size="sm"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <HighlightText text={ws.name} query={trimmedQuery} />
                      </span>
                      {isCurrent ? (
                        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                          {t(($) => $.workspaces.current)}
                        </span>
                      ) : (
                        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                          {ws.slug}
                        </span>
                      )}
                    </CommandPrimitive.Item>
                  );
                })}
              </CommandPrimitive.Group>
            )}

            {/* Pages section — Account & Workspace pages */}
            {filteredPages.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.pages)}
                className={GROUP_CLASS}
              >
                {filteredPages.map((page) => {
                  const PageIcon = page.icon;
                  return (
                    <CommandPrimitive.Item
                      key={page.id}
                      value={page.id}
                      onSelect={() => handlePageSelect(page.href)}
                      className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                    >
                      <PageIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        <HighlightText text={page.label} query={trimmedQuery} />
                      </span>
                    </CommandPrimitive.Item>
                  );
                })}
              </CommandPrimitive.Group>
            )}

            {/* Commands section */}
            {filteredCommands.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.commands)}
                className={GROUP_CLASS}
              >
                {filteredCommands.map((cmd) => (
                  <CommandPrimitive.Item
                    key={cmd.key}
                    value={`command:${cmd.key}`}
                    onSelect={cmd.onSelect}
                    className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                  >
                    <cmd.icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      <HighlightText text={cmd.label} query={trimmedQuery} />
                    </span>
                    {cmd.trailing}
                  </CommandPrimitive.Item>
                ))}
              </CommandPrimitive.Group>
            )}

            {/* Agents section — workspace-active only */}
            {filteredAgents.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.agents)}
                className={GROUP_CLASS}
              >
                {filteredAgents.map((agent) => (
                  <CommandPrimitive.Item
                    key={`agent:${agent.id}`}
                    value={`agent:${agent.id}`}
                    onSelect={() => handleAgentSelect(agent.id)}
                    className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                  >
                    {agent.avatar_url ? (
                      <ActorAvatarBase
                        name={agent.name}
                        initials={memberInitials(agent.name)}
                        avatarUrl={resolvePublicFileUrl(agent.avatar_url)}
                        size="sm"
                      />
                    ) : (
                      <Bot className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        <HighlightText text={agent.name} query={trimmedQuery} />
                      </div>
                      {agent.description ? (
                        <div className="truncate text-caption text-muted-foreground">
                          <HighlightText
                            text={agent.description}
                            query={trimmedQuery}
                          />
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      aria-label={t(($) => $.agents.chat_with, {
                        name: agent.name,
                      })}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAgentChatSelect(agent.id);
                      }}
                      className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <MessageSquare className="size-3" />
                      <span>{t(($) => $.agents.chat_action)}</span>
                    </button>
                  </CommandPrimitive.Item>
                ))}
              </CommandPrimitive.Group>
            )}

            {/* Members section — workspace-active only */}
            {filteredMembers.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.members)}
                className={GROUP_CLASS}
              >
                {filteredMembers.map((member) => (
                  <CommandPrimitive.Item
                    key={member.user_id}
                    value={`member:${member.user_id}`}
                    onSelect={() => handleMemberSelect(member.user_id)}
                    className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                  >
                    <ActorAvatarBase
                      name={member.name}
                      initials={memberInitials(member.name)}
                      avatarUrl={resolvePublicFileUrl(member.avatar_url)}
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        <HighlightText text={member.name} query={trimmedQuery} />
                      </div>
                      <div className="truncate text-caption text-muted-foreground">
                        <HighlightText text={member.email} query={trimmedQuery} />
                      </div>
                    </div>
                  </CommandPrimitive.Item>
                ))}
              </CommandPrimitive.Group>
            )}

            {/* Knowledge Docs section — account-safe cached docs */}
            {filteredKnowledgeDocs.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.knowledge)}
                className={GROUP_CLASS}
              >
                {filteredKnowledgeDocs.map((doc) => (
                  <CommandPrimitive.Item
                    key={`knowledge:${doc.id}`}
                    value={`knowledge:${doc.id}`}
                    onSelect={() => handleKnowledgeDocSelect(doc.id)}
                    className="flex cursor-default select-none flex-col gap-1 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                  >
                    <div className="flex items-center gap-2.5">
                      <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">
                        <HighlightText text={doc.title} query={trimmedQuery} />
                      </span>
                      {doc.status === "draft" ? (
                        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                          {t(($) => $.knowledge.draft)}
                        </span>
                      ) : doc.status === "archived" ? (
                        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                          {t(($) => $.knowledge.archived)}
                        </span>
                      ) : null}
                    </div>
                    {doc.summary ? (
                      <div className="flex items-start gap-2 pl-[26px]">
                        <span className="truncate text-caption text-muted-foreground">
                          <HighlightText text={doc.summary} query={trimmedQuery} />
                        </span>
                      </div>
                    ) : null}
                  </CommandPrimitive.Item>
                ))}
              </CommandPrimitive.Group>
            )}

            {isLoading && !hasResults && (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            )}

            {!isLoading &&
              trimmedQuery &&
              !results.issuesFailed &&
              !results.projectsFailed &&
              !hasResults &&
              filteredPages.length === 0 &&
              filteredCommands.length === 0 && (
                <CommandPrimitive.Empty className="py-10 text-center text-body text-muted-foreground">
                  {t(($) => $.empty.no_results)}
                </CommandPrimitive.Empty>
              )}

            {partitionedResults.liveProjects.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.projects)}
                className={GROUP_CLASS}
              >
                {partitionedResults.liveProjects.map((project) => (
                  <ProjectResultRow
                    key={`project:${project.id}`}
                    project={project}
                    query={effectiveHighlightQuery}
                    disabled={effectiveIssueProjectDisabled}
                    onSelect={handleSelect}
                  />
                ))}
              </CommandPrimitive.Group>
            )}

            {partitionedResults.liveIssues.length > 0 && (
              <CommandPrimitive.Group
                heading={
                  !activeWsId && navigationWorkspace
                    ? `${t(($) => $.groups.issues)} · ${t(($) => $.account.cached_preview_hint, { workspace: navigationWorkspace.name })}`
                    : t(($) => $.groups.issues)
                }
                className={GROUP_CLASS}
              >
                {partitionedResults.liveIssues.map((issue) => (
                  <IssueResultRow
                    key={issue.id}
                    issue={issue}
                    query={effectiveHighlightQuery}
                    disabled={effectiveIssueProjectDisabled}
                    showAssignee={Boolean(activeWsId)}
                    onSelect={handleSelect}
                  />
                ))}
              </CommandPrimitive.Group>
            )}

            {hasAccountSearchHandoff && navigationWorkspace && (
              <CommandPrimitive.Group className={GROUP_CLASS}>
                <CommandPrimitive.Item
                  key="account:search-in-workspace"
                  value="account:search-in-workspace"
                  onSelect={handleSearchInWorkspace}
                  className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2 text-body outline-none data-selected:bg-accent"
                >
                  <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {t(($) => $.account.search_in_workspace, {
                      query: trimmedQuery,
                      workspace: navigationWorkspace.name,
                    })}
                  </span>
                </CommandPrimitive.Item>
              </CommandPrimitive.Group>
            )}

            {docsSearch.results.length > 0 && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.docs)}
                className={GROUP_CLASS}
              >
                {docsSearch.results.map((result) => {
                  const { entry, snippet, highlightQuery } = result;
                  const value = entry.anchor
                    ? `doc:${entry.slug}#${entry.anchor}`
                    : `doc:${entry.slug}`;
                  const DocIcon = entry.anchor ? Hash : BookOpen;
                  return (
                    <CommandPrimitive.Item
                      key={value}
                      value={value}
                      onSelect={() => handleDocSelect(entry.slug, entry.anchor)}
                      className="flex cursor-default select-none flex-col gap-1 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                    >
                      <div className="flex items-center gap-2.5">
                        <DocIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">
                          <HighlightText
                            text={entry.title}
                            query={highlightQuery}
                          />
                          {entry.section ? (
                            <>
                              <span className="text-muted-foreground">
                                {" › "}
                              </span>
                              <HighlightText
                                text={entry.section}
                                query={highlightQuery}
                              />
                            </>
                          ) : null}
                        </span>
                        {entry.group ? (
                          <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                            {entry.group}
                          </span>
                        ) : null}
                      </div>
                      {snippet ? (
                        <div className="flex items-start gap-2 pl-[26px]">
                          <span className="truncate text-caption text-muted-foreground">
                            <HighlightText
                              text={snippet}
                              query={highlightQuery}
                            />
                          </span>
                        </div>
                      ) : null}
                    </CommandPrimitive.Item>
                  );
                })}
                {docsSearch.total > docsSearch.results.length ? (
                  <CommandPrimitive.Item
                    key="doc:search-all"
                    value="doc:search-all"
                    onSelect={handleSearchInDocs}
                    className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2 text-body outline-none data-selected:bg-accent"
                  >
                    <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {t(($) => $.docs.search_all, { query: trimmedQuery })}
                    </span>
                    <span className="ml-auto shrink-0 text-caption text-muted-foreground">
                      {t(($) => $.docs.more_count, { count: docsSearch.total })}
                    </span>
                  </CommandPrimitive.Item>
                ) : null}
              </CommandPrimitive.Group>
            )}

            {partitionedResults.hasCancelled && (
              <CommandPrimitive.Group
                heading={t(($) => $.groups.cancelled)}
                className={GROUP_CLASS}
              >
                {partitionedResults.cancelledProjects.map((project) => (
                  <ProjectResultRow
                    key={`project:${project.id}`}
                    project={project}
                    query={effectiveHighlightQuery}
                    disabled={effectiveIssueProjectDisabled}
                    onSelect={handleSelect}
                  />
                ))}
                {partitionedResults.cancelledIssues.map((issue) => (
                  <IssueResultRow
                    key={issue.id}
                    issue={issue}
                    query={effectiveHighlightQuery}
                    disabled={effectiveIssueProjectDisabled}
                    showAssignee={Boolean(activeWsId)}
                    onSelect={handleSelect}
                  />
                ))}
              </CommandPrimitive.Group>
            )}

            {!trimmedQuery && recentIssues.length > 0 && (
              <CommandPrimitive.Group
                heading={
                  <>
                    <Clock className="size-3" />
                    <span>{t(($) => $.groups.recent)}</span>
                  </>
                }
                className={`${GROUP_CLASS} [&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:items-center [&_[cmdk-group-heading]]:gap-2`}
              >
                {recentIssues.map((item) => (
                  <CommandPrimitive.Item
                    key={item.id}
                    value={item.id}
                    onSelect={handleSelect}
                    className="flex cursor-default select-none items-center gap-2.5 rounded-lg px-3 py-2.5 text-body outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-accent"
                  >
                    <StatusIcon
                      status={item.status}
                      category={issueStatusCategory(item) ?? undefined}
                      className="size-4 shrink-0"
                    />
                    <span className="text-caption text-muted-foreground shrink-0">
                      {item.identifier}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    <IssueAssigneeAvatar
                      assigneeType={item.assignee_type}
                      assigneeId={item.assignee_id}
                    />
                  </CommandPrimitive.Item>
                ))}
              </CommandPrimitive.Group>
            )}

            {!isLoading && !trimmedQuery && recentIssues.length === 0 && (
              <div className="px-5 py-4 text-center text-caption text-muted-foreground">
                {t(($) => $.empty.type_to_search)}
              </div>
            )}
          </CommandPrimitive.List>
        </CommandPrimitive>
      </DialogContent>
    </Dialog>
  );
}
