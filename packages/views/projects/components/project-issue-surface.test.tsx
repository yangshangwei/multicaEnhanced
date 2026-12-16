import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { ProjectIssueSurface } from "./project-issue-surface";

const mocks = vi.hoisted(() => ({
  listIssues: vi.fn(),
  listIterations: vi.fn(),
  getIterationCapabilities: vi.fn(),
  getIterationIssues: vi.fn(),
  updateIssue: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@multica/core/api", async (original) => ({
  ...(await original<typeof import("@multica/core/api")>()),
  api: {
    ...(await original<typeof import("@multica/core/api")>()).api,
    listIssues: mocks.listIssues,
    listIterations: mocks.listIterations,
    getIterationCapabilities: mocks.getIterationCapabilities,
    getIterationIssues: mocks.getIterationIssues,
  },
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "workspace-1", useOptionalWorkspaceId: () => "workspace-1" }));
vi.mock("@multica/core/paths", async (original) => ({
  ...(await original<typeof import("@multica/core/paths")>()),
  useWorkspacePaths: () => ({ iterationDetail: (id: string) => `/workspace/iterations/${id}` }),
}));
vi.mock("@multica/core/issues/mutations", () => ({
  useUpdateIssue: () => ({ mutateAsync: mocks.updateIssue }),
}));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ entryOf: (key: string) => key === "needs_design" ? { name: "Design review" } : undefined }),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("../../issues/surface/issue-surface", () => ({
  IssueSurface: ({ isScopeEmpty, headerActions, renderEmpty, scopeFilter, scopeSummary, queryFilters }: {
    isScopeEmpty: boolean;
    headerActions: (context: { controller: { openCreateIssue: () => void } }) => ReactNode;
    renderEmpty: (context: { controller: { openCreateIssue: () => void } }) => ReactNode;
    scopeFilter?: ReactNode;
    scopeSummary?: ReactNode;
    queryFilters?: unknown;
  }) => {
    const context = { controller: { openCreateIssue: vi.fn() } };
    return <>
      {scopeSummary}
      {scopeFilter}
      <output data-testid="project-iteration-query-filters">{JSON.stringify(queryFilters) ?? "undefined"}</output>
      {isScopeEmpty ? renderEmpty(context) : headerActions(context)}
    </>;
  },
}));

const project: Project = {
  id: "project-1", workspace_id: "workspace-1", title: "Launch", description: null,
  icon: null, status: "planned", priority: "none", lead_type: null, lead_id: null,
  start_date: null, due_date: null, created_at: "2026-10-11", updated_at: "2026-10-11",
  issue_count: 0, done_count: 0, resource_count: 0,
};
const issue: Issue = {
  id: "candidate", workspace_id: "workspace-1", number: 12, identifier: "MUL-12",
  title: "Review the launch design", description: null, status: "needs_design", status_category: "in_review",
  priority: "medium", assignee_type: "member", assignee_id: "member-1", creator_type: "member", creator_id: "member-1",
  parent_issue_id: null, project_id: null, position: 0, stage: null, start_date: null, due_date: null,
  metadata: {}, properties: {}, created_at: "2026-10-11", updated_at: "2026-10-11",
};
const navigation: NavigationAdapter = {
  pathname: "/workspace/projects/project-1",
  searchParams: new URLSearchParams(),
  hash: "",
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  getShareableUrl: (path) => path,
};

function renderProject(client: QueryClient, issueCount: number, locale: "en" | "zh-Hans") {
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={navigation}>
        <ProjectIssueSurface
          project={{ ...project, issue_count: issueCount }}
          scope={{ type: "project", projectId: project.id }}
        />
      </NavigationProvider>
    </QueryClientProvider>,
    { locale },
  );
}

describe("ProjectIssueSurface candidate browsing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listIssues.mockResolvedValue({ issues: [issue], total: 1 });
    mocks.listIterations.mockResolvedValue({ workspace_id: "workspace-1", items: [], next_cursor: null });
    mocks.getIterationCapabilities.mockResolvedValue({
      workspace_id: "workspace-1", schema_version: 1, supported: true,
      enabled: false, manual: true, atomic_handoff: true,
    });
    mocks.getIterationIssues.mockResolvedValue({
      workspace_id: "workspace-1", iteration_id: "iteration-1", scope_revision: 1,
      items: [], total: 0, next_cursor: null,
    });
    mocks.updateIssue.mockResolvedValue({ ...issue, project_id: project.id });
  });

  // Eligibility and pagination matrices live in core/projects/issue-candidates.test.ts.
  it.each([
    { issueCount: 0, locale: "en" as const, linkLabel: "Link an existing issue" },
    { issueCount: 3, locale: "zh-Hans" as const, linkLabel: "关联已有任务" },
  ])("opens a browsable picker from the $locale project with $issueCount tasks", async ({ issueCount, locale, linkLabel }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    renderProject(client, issueCount, locale);
    expect(mocks.listIssues).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: linkLabel }));

    const candidate = await screen.findByRole("option", { name: /Review the launch design/ });
    expect(candidate).toHaveTextContent("MUL-12");
    expect(candidate).toHaveTextContent("Design review");
    expect(screen.getByRole("combobox")).toHaveValue("");
    expect(mocks.listIssues).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: "workspace-1", include_no_project: true, q: "" }));
    fireEvent.click(candidate);

    expect(mocks.updateIssue).toHaveBeenCalledExactlyOnceWith({ id: issue.id, project_id: project.id });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    client.clear();
  });

  it("shows the selected scope label and sends each project iteration range to the task surface", async () => {
    const user = userEvent.setup();
    const activeIteration = {
      id: "active-iteration", workspace_id: "workspace-1", name: "Sprint 8", status: "active", mode: "manual",
      description: null, coordinator_user_id: null, start_date: "2026-10-01", end_date: "2026-10-14",
      timezone: "UTC", revision: 1, scope_revision: 3, started_at: null, logical_ended_at: null, processed_at: null,
    };
    const plannedIteration = {
      ...activeIteration, id: "planned-iteration", name: "Sprint 9", status: "planned", scope_revision: 1,
    };
    mocks.getIterationCapabilities.mockResolvedValue({
      workspace_id: "workspace-1", schema_version: 1, supported: true,
      enabled: true, manual: true, atomic_handoff: true,
    });
    mocks.listIterations.mockResolvedValue({
      workspace_id: "workspace-1", items: [activeIteration, plannedIteration], next_cursor: null,
    });
    mocks.getIterationIssues.mockImplementation(async (_wsId, iterationId, params) => ({
      workspace_id: "workspace-1",
      iteration_id: iterationId,
      scope_revision: 3,
      items: [],
      total: params?.status_category === "done" ? 1 : iterationId === "active-iteration" ? 2 : 1,
      next_cursor: null,
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    renderProject(client, 3, "en");

    const trigger = await screen.findByRole("combobox", { name: "Iteration scope" });
    await waitFor(() => expect(mocks.listIterations.mock.calls[0]?.[1]).toEqual({
      limit: "100",
      project_id: project.id,
    }));
    expect(trigger).toHaveTextContent("Iteration scope");
    expect(trigger).toHaveTextContent("All tasks");
    expect(await screen.findByText("1 / 2 tasks completed")).toBeInTheDocument();

    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Current iteration · Sprint 8" }));
    await waitFor(() => expect(screen.getByTestId("project-iteration-query-filters")).toHaveTextContent(
      JSON.stringify({ iteration_ids: [activeIteration.id] }),
    ));

    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "No iteration" }));
    await waitFor(() => expect(screen.getByTestId("project-iteration-query-filters")).toHaveTextContent(
      JSON.stringify({ include_no_iteration: true }),
    ));

    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Planned iterations" }));
    await waitFor(() => expect(screen.getByTestId("project-iteration-query-filters")).toHaveTextContent(
      JSON.stringify({ iteration_ids: [plannedIteration.id] }),
    ));

    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "All tasks" }));
    expect(screen.getByTestId("project-iteration-query-filters")).toHaveTextContent("undefined");
    client.clear();
  });

  it("offers recovery when the current-iteration progress reads disagree", async () => {
    const activeIteration = {
      id: "active-iteration", workspace_id: "workspace-1", name: "Sprint 8", status: "active", mode: "manual",
      description: null, coordinator_user_id: null, start_date: "2026-10-01", end_date: "2026-10-14",
      timezone: "UTC", revision: 1, scope_revision: 3, started_at: null, logical_ended_at: null, processed_at: null,
    };
    mocks.getIterationCapabilities.mockResolvedValue({
      workspace_id: "workspace-1", schema_version: 1, supported: true,
      enabled: true, manual: true, atomic_handoff: true,
    });
    mocks.listIterations.mockResolvedValue({
      workspace_id: "workspace-1", items: [activeIteration], next_cursor: null,
    });
    mocks.getIterationIssues.mockImplementation(async (_wsId, iterationId, params) => ({
      workspace_id: "workspace-1",
      iteration_id: iterationId,
      scope_revision: params?.status_category === "done" ? 3 : 4,
      items: [],
      total: params?.status_category === "done" ? 1 : 2,
      next_cursor: null,
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

    renderProject(client, 3, "en");

    expect(await screen.findByText("Progress changed while loading.")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry" });
    mocks.getIterationIssues.mockImplementation(async (_wsId, iterationId, params) => ({
      workspace_id: "workspace-1",
      iteration_id: iterationId,
      scope_revision: 5,
      items: [],
      total: params?.status_category === "done" ? 1 : 2,
      next_cursor: null,
    }));
    fireEvent.click(retry);

    expect(await screen.findByText("1 / 2 tasks completed")).toBeInTheDocument();
    client.clear();
  });
});
