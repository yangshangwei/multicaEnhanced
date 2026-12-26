import { useEffect } from "react";
import { createMemoryRouter, Outlet, useMatches, useParams } from "react-router-dom";
import type { RouteObject } from "react-router-dom";
import { WorkspaceRouteLayout } from "./components/workspace-route-layout";
import { DesktopRouteErrorPage } from "./components/route-error-page";
import { lazyRoute } from "./platform/lazy-route";

const DesktopAccountWorkbenchRoute = lazyRoute(() =>
  import("./platform/account-workbench-route").then((m) => ({
    default: m.DesktopAccountWorkbenchRoute,
  })),
);
const loadIssuesPage = () =>
  import("@multica/views/issues/page").then((m) => ({
    default: m.IssuesPage,
  }));
const IssuesPage = lazyRoute(loadIssuesPage);

let issuesPagePreloaded = false;
export function preloadIssuesPage(): void {
  if (issuesPagePreloaded) return;
  issuesPagePreloaded = true;
  void loadIssuesPage().catch(() => {
    issuesPagePreloaded = false;
  });
}
const loadIssueDetailPage = () =>
  import("./pages/issue-detail-page").then((m) => ({
    default: m.IssueDetailPage,
  }));
const IssueDetailPage = lazyRoute(loadIssueDetailPage);

let issueDetailPreloaded = false;
export function preloadIssueDetailRoute(): void {
  if (issueDetailPreloaded) return;
  issueDetailPreloaded = true;
  void loadIssueDetailPage().catch(() => {
    issueDetailPreloaded = false;
  });
}
const ProjectsPage = lazyRoute(() =>
  import("@multica/views/projects/components").then((m) => ({
    default: m.ProjectsPage,
  })),
);
const ProjectDetailPage = lazyRoute(() =>
  import("./pages/project-detail-page").then((m) => ({
    default: m.ProjectDetailPage,
  })),
);
const AutopilotsPage = lazyRoute(() =>
  import("@multica/views/autopilots/components").then((m) => ({
    default: m.AutopilotsPage,
  })),
);
const TemplateCreateAutopilotRoute = lazyRoute(() =>
  import("@multica/views/autopilots/components").then((m) => ({
    default: m.TemplateCreateAutopilotRoute,
  })),
);
const AutopilotDetailPage = lazyRoute(() =>
  import("./pages/autopilot-detail-page").then((m) => ({
    default: m.AutopilotDetailPage,
  })),
);
const MyIssuesPage = lazyRoute(() =>
  import("@multica/views/my-issues").then((m) => ({
    default: m.MyIssuesPage,
  })),
);
const DesktopRuntimesPage = lazyRoute(() =>
  import("./components/desktop-runtimes-page").then((m) => ({
    default: m.DesktopRuntimesPage,
  })),
);
const RuntimeDetailPage = lazyRoute(() =>
  import("./pages/runtime-detail-page").then((m) => ({
    default: m.RuntimeDetailPage,
  })),
);
const RuntimeSettingsPage = lazyRoute(() =>
  import("./pages/runtime-detail-page").then((m) => ({
    default: m.RuntimeSettingsPage,
  })),
);
const SkillsPage = lazyRoute(() =>
  import("@multica/views/skills").then((m) => ({
    default: m.SkillsPage,
  })),
);
const SkillDetailPage = lazyRoute(() =>
  import("./pages/skill-detail-page").then((m) => ({
    default: m.SkillDetailPage,
  })),
);
const McpPage = lazyRoute(() =>
  import("@multica/views/mcp").then((m) => ({
    default: m.McpPage,
  })),
);
const MarketplacePage = lazyRoute(() =>
  import("@multica/views/marketplace").then((m) => ({
    default: m.MarketplacePage,
  })),
);
const DesktopAgentsPage = lazyRoute(() =>
  import("./components/desktop-agents-page").then((m) => ({
    default: m.DesktopAgentsPage,
  })),
);
const ChooseCreateMethodPage = lazyRoute(() =>
  import("@multica/views/agents").then((m) => ({
    default: m.ChooseCreateMethodPage,
  })),
);
const ManualCreateAgentPage = lazyRoute(() =>
  import("@multica/views/agents").then((m) => ({
    default: m.ManualCreateAgentPage,
  })),
);
const TemplateCreateAgentPage = lazyRoute(() =>
  import("@multica/views/agents").then((m) => ({
    default: m.TemplateCreateAgentPage,
  })),
);
const AgentApprovalsPage = lazyRoute(() =>
  import("@multica/views/agents").then((m) => ({
    default: m.AgentApprovalsPage,
  })),
);
const AiCreateAgentPage = lazyRoute(() =>
  import("@multica/views/agents").then((m) => ({
    default: m.AiCreateAgentPage,
  })),
);
const AiBuilderSessionPage = lazyRoute(() =>
  import("./pages/ai-builder-session-page").then((m) => ({
    default: m.AiBuilderSessionPage,
  })),
);
const AgentDetailPage = lazyRoute(() =>
  import("./pages/agent-detail-page").then((m) => ({
    default: m.AgentDetailPage,
  })),
);
const MemberDetailPage = lazyRoute(() =>
  import("./pages/member-detail-page").then((m) => ({
    default: m.MemberDetailPage,
  })),
);
const SquadsPage = lazyRoute(() =>
  import("@multica/views/squads").then((m) => ({
    default: m.SquadsPage,
  })),
);
const ChooseCreateSquadMethodPage = lazyRoute(() =>
  import("@multica/views/squads").then((m) => ({
    default: m.ChooseCreateSquadMethodPage,
  })),
);
const ManualCreateSquadPage = lazyRoute(() =>
  import("@multica/views/squads").then((m) => ({
    default: m.ManualCreateSquadPage,
  })),
);
const TemplateCreateSquadPage = lazyRoute(() =>
  import("@multica/views/squads").then((m) => ({
    default: m.TemplateCreateSquadPage,
  })),
);
const SquadDetailPageView = lazyRoute(() =>
  import("@multica/views/squads").then((m) => ({
    default: m.SquadDetailPage,
  })),
);
const IterationsPage = lazyRoute(() =>
  import("@multica/views/iterations").then((m) => ({
    default: m.IterationsPage,
  })),
);
const TriagePage = lazyRoute(() =>
  import("@multica/views/triage").then((m) => ({
    default: m.TriagePage,
  })),
);
const LegacyInboxRoute = lazyRoute(() =>
  import("@multica/views/inbox").then((m) => ({
    default: m.LegacyInboxRoute,
  })),
);
const ChatPage = lazyRoute(() =>
  import("@multica/views/chat/page").then((m) => ({
    default: m.ChatPage,
  })),
);
const AttachmentPreviewRoute = lazyRoute(() =>
  import("./pages/attachment-preview-page").then((m) => ({
    default: m.AttachmentPreviewRoute,
  })),
);
const DashboardPage = lazyRoute(() =>
  import("@multica/views/dashboard").then((m) => ({
    default: m.DashboardPage,
  })),
);
const DocsPage = lazyRoute(() =>
  import("@multica/views/docs").then((m) => ({
    default: m.DocsPage,
  })),
);
const ChangelogPage = lazyRoute(() =>
  import("@multica/views/changelog").then((m) => ({
    default: m.ChangelogPage,
  })),
);
const DesktopSettingsRoute = lazyRoute(() =>
  import("./components/desktop-settings-route").then((m) => ({
    default: m.DesktopSettingsRoute,
  })),
);

/**
 * Wraps `DocsPage` so it can read the slug out of the splat param.
 *
 * A docs slug can contain a slash (`developers/contributing`), so the route is
 * `docs/*` and the whole remainder is the slug. Undefined at `/docs` itself,
 * which is the index.
 */
function DocsRoute() {
  const params = useParams();
  const slug = params["*"] ?? "";
  return <DocsPage slug={slug || undefined} />;
}

function ChangelogRoute() {
  return <ChangelogPage desktopVersion={window.desktopAPI.appInfo.version || null} />;
}

/**
 * Sets document.title from the deepest matched route's handle.title.
 * The tab system observes document.title via MutationObserver.
 * Pages with dynamic titles (e.g. issue detail) override by setting
 * document.title directly via useDocumentTitle().
 */
function TitleSync() {
  const matches = useMatches();
  const title = [...matches]
    .reverse()
    .find((m) => (m.handle as { title?: string })?.title)
    ?.handle as { title?: string } | undefined;

  useEffect(() => {
    if (title?.title) document.title = title.title;
  }, [title?.title]);

  return null;
}

/** Wrapper that renders route children + TitleSync */
function PageShell() {
  return (
    <>
      <TitleSync />
      <Outlet />
    </>
  );
}

/**
 * Route definitions shared by all tabs.
 *
 * Account is a persistent global tab. Workspace session paths are scoped: `/{slug}/{route}/...`. Pre-workspace
 * flows (create workspace, accept invite) are NOT routes — they render as a
 * window-level overlay via `WindowOverlay`, dispatched by the navigation
 * adapter's transition-path interception. The `activeWorkspaceSlug` in the
 * tab store decides which workspace's tabs are visible in the TabBar;
 * workspace-less state (zero-workspace user) shows the overlay instead.
 *
 * The root index route stays as a harmless safety net. With per-workspace
 * tabs, nothing should construct a tab at `/` — but if one ever slips
 * through (malformed persisted state that dodges the migration, direct
 * router.navigate from unforeseen code), the index falls back to null
 * rather than 404; App.tsx's bootstrap repoints activeWorkspaceSlug on the
 * next render pass.
 */
export const appRoutes: RouteObject[] = [
  {
    element: <PageShell />,
    errorElement: <DesktopRouteErrorPage />,
    children: [
      { index: true, element: null },
      { path: "account", element: <DesktopAccountWorkbenchRoute /> },
      {
        path: ":workspaceSlug",
        element: <WorkspaceRouteLayout />,
        children: [
          // A bare `/{slug}` URL is normalized to `/{slug}/issues` by
          // sanitizeTabPath before it ever becomes a session, so the index
          // route is unreachable in practice; null keeps it a harmless
          // safety net instead of an in-router <Navigate> (MUL-4741
          // invariant 1: the router never self-navigates).
          { index: true, element: null },
          {
            path: "issues",
            element: <IssuesPage />,
            handle: { title: "Issues" },
          },
          {
            path: "issues/:id",
            element: <IssueDetailPage />,
            handle: { title: "Issue" },
          },
          {
            path: "projects",
            element: <ProjectsPage />,
            handle: { title: "Projects" },
          },
          {
            path: "projects/:id",
            element: <ProjectDetailPage />,
            handle: { title: "Project" },
          },
          {
            path: "projects/:id/code",
            element: <ProjectDetailPage initialSection="code" />,
            handle: { title: "Project" },
          },
          {
            path: "autopilots",
            element: <AutopilotsPage />,
            handle: { title: "Autopilot" },
          },
          {
            // Static, so it resolves ahead of autopilots/:id — the same
            // ordering agents/new relies on. A workspace-scoped session route,
            // not a WindowOverlay: overlays are for pre-workspace one-shots.
            path: "autopilots/new/template",
            element: <TemplateCreateAutopilotRoute />,
            handle: { title: "Autopilot" },
          },
          {
            path: "autopilots/:id",
            element: <AutopilotDetailPage />,
            handle: { title: "Autopilot" },
          },
          {
            path: "my-issues",
            element: <MyIssuesPage />,
            handle: { title: "My Issues" },
          },
          {
            path: "runtimes",
            element: <DesktopRuntimesPage />,
            handle: { title: "Runtimes" },
          },
          {
            path: "runtimes/:id",
            element: <RuntimeDetailPage />,
            handle: { title: "Machine" },
          },
          {
            path: "runtimes/:id/runtime/:runtimeId",
            element: <RuntimeSettingsPage />,
            handle: { title: "Runtime" },
          },
          { path: "skills", element: <SkillsPage />, handle: { title: "Skills" } },
          { path: "mcp", element: <McpPage />, handle: { title: "MCP" } },
          { path: "marketplace", element: <MarketplacePage />, handle: { title: "Capability market" } },
          {
            path: "skills/:id",
            element: <SkillDetailPage />,
            handle: { title: "Skill" },
          },
          { path: "agents", element: <DesktopAgentsPage />, handle: { title: "Agents" } },
          {
            path: "agents/new",
            element: <ChooseCreateMethodPage />,
            handle: { title: "Create Agent" },
          },
          {
            path: "agents/new/manual",
            element: <ManualCreateAgentPage />,
            handle: { title: "Create Agent" },
          },
          {
            path: "agents/new/template",
            element: <TemplateCreateAgentPage />,
            handle: { title: "Create Agent" },
          },
          {
            // Static, so it resolves ahead of agents/:id — the same ordering
            // agents/new relies on.
            path: "agents/approvals",
            element: <AgentApprovalsPage />,
            handle: { title: "Approvals" },
          },
          {
            path: "agents/new/ai",
            element: <AiCreateAgentPage />,
            handle: { title: "Create Agent" },
          },
          {
            path: "agents/new/ai/:sessionId",
            element: <AiBuilderSessionPage />,
            handle: { title: "Create Agent" },
          },
          {
            path: "agents/:id",
            element: <AgentDetailPage />,
            handle: { title: "Agent" },
          },
          {
            path: "members/:id",
            element: <MemberDetailPage />,
            handle: { title: "Member" },
          },
          { path: "squads", element: <SquadsPage />, handle: { title: "Squads" } },
          {
            path: "squads/new",
            element: <ChooseCreateSquadMethodPage />,
            handle: { title: "Create Squad" },
          },
          {
            path: "squads/new/manual",
            element: <ManualCreateSquadPage />,
            handle: { title: "Create Squad" },
          },
          {
            path: "squads/new/template",
            element: <TemplateCreateSquadPage />,
            handle: { title: "Create Squad" },
          },
          {
            path: "squads/:id",
            element: <SquadDetailPageView />,
            handle: { title: "Squad" },
          },
          { path: "iterations", element: <IterationsPage mainLandmark />, handle: { title: "Iterations" } },
          { path: "iterations/:id", element: <IterationsPage mainLandmark />, handle: { title: "Iteration" } },
          { path: "triage", element: <TriagePage />, handle: { title: "Triage" } },
          { path: "inbox", element: <LegacyInboxRoute />, handle: { title: "Inbox" } },
          { path: "chat", element: <ChatPage />, handle: { title: "Chat" } },
          {
            path: "attachments/:id/preview",
            element: <AttachmentPreviewRoute />,
            handle: { title: "Attachment" },
          },
          {
            path: "usage",
            element: <DashboardPage />,
            handle: { title: "Usage" },
          },
          // In-app documentation. An ordinary session route, not a
          // WindowOverlay: it is workspace-scoped and belongs in a tab.
          { path: "docs", element: <DocsRoute />, handle: { title: "Docs" } },
          { path: "changelog", element: <ChangelogRoute />, handle: { title: "Changelog" } },
          {
            // A splat rather than `:page` because a docs slug can nest —
            // `developers/contributing` is two segments.
            path: "docs/*",
            element: <DocsRoute />,
            handle: { title: "Docs" },
          },
          {
            path: "settings",
            element: <DesktopSettingsRoute />,
            handle: { title: "Settings" },
          },
        ],
      },
    ],
  },
];

/**
 * Create an app router for a tab session. Owned exclusively by the tab
 * Coordinator (`tab-coordinator.ts`), which reconciles each router to its
 * tab session's URL and never lets routes self-navigate.
 */
export function createAppRouter(initialUrl = "/") {
  return createMemoryRouter(appRoutes, {
    initialEntries: [initialUrl],
  });
}
