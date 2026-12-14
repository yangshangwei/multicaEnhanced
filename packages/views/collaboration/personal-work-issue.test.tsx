import { afterEach, expect, it, vi } from "vitest";
import { cleanup, screen, fireEvent, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { collaborationScope, parseCollaborationIssue, savePersonalWorkCreation, readPersonalWorkCreations, readPersonalWorkForm, savePersonalWorkForm, type CollaborationIssue, type PersonalWorkForm } from "@multica/core/collaboration";
import { projectKeys } from "@multica/core/projects/queries";
import { issueStatusKeys } from "@multica/core/issue-statuses/queries";
import type { IssueStatusEntry } from "@multica/core/types";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { collaborationIssueFixture } from "@multica/core/collaboration/test-fixtures";
import { renderWithI18n } from "../test/i18n";
import { PersonalWorkIssueEntry, PersonalWorkIssueLayout } from "./personal-work-issue";
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("../navigation", () => ({ useNavigation: () => navigation }));
// Avatar rendering has its own suite; assert this caller supplies its workspace.
vi.mock("../common/actor-avatar", () => ({ ActorAvatar: ({ actorId }: { actorId: string }) => <span data-testid={`avatar-${actorId}`} data-workspace={useWorkspaceId()} /> }));
const id = "00000000-0000-4000-8000-000000000001";
const requestId = "00000000-0000-4000-8000-000000000002";
vi.mock("@multica/core/auth", () => ({ useAuthStore: { getState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }) } }));
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
vi.setConfig({ testTimeout: 15_000 });
afterEach(() => { cleanup(); client.clear(); localStorage.clear(); vi.unstubAllGlobals(); navigation.push.mockClear(); });
const issue = { ...parseCollaborationIssue(collaborationIssueFixture)!, personal_work_issue_version: 1 as const, human_delivery_version: 1 as const, write_context: { participant_epoch: "1", account_epoch: "1" }, id, handler: { user_id: id, name: "Handler", avatar_url: "", external: false } };
function statusEntry(key: string, category: IssueStatusEntry["category"] = "backlog", archived_at: string | null = null): IssueStatusEntry {
  return { id: key, workspace_id: id, key, name: key, description: "", category, color: "#ec7a2d", is_system: false, position: 0, archived_at, created_at: "", updated_at: "" };
}
const target = { personal_work_issue_version: 1, state: "available", request_id: requestId, work_issue: { id, workspace_id: id, workspace_slug: "development", identifier: "DEV-142", title: "Confirmed" } };
it("keeps exact-request recovery visible after a lost response even when the forward mapping exists", async () => {
  setApiInstance(new ApiClient("https://personal.example"));
  const scope = collaborationScope(id);
  const draftScope = { ...scope, issueId: id };
  savePersonalWorkCreation({ kind: "request", scope: { server: scope.server, userId: id, issueId: id }, createdAt: 1, input: { request_id: requestId, expected_collaboration_revision: "1", expected_lifecycle_epoch: "1", expected_participant_epoch: "1", expected_account_epoch: "1", target_workspace_id: id, agent_id: id, title: "Confirmed", description: "Requirement", status: "todo", priority: "none", allow_duplicate: false } });
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(target)));
  vi.stubGlobal("fetch", fetcher);
  renderWithI18n(<QueryClientProvider client={client}><PersonalWorkIssueEntry scope={scope} issue={issue} /></QueryClientProvider>);
  expect(await screen.findByRole("button", { name: "Check creation result" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue development" })).toBeVisible();
  expect(navigation.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check creation result" }));
  await waitFor(() => expect(readPersonalWorkCreations(draftScope)).toHaveLength(0));
  expect(fetcher.mock.calls.some((call) => String(call[0]).includes(`/operations/${requestId}`))).toBe(true);
  expect(navigation.push).toHaveBeenCalledWith(`/development/issues/${id}`);
});
it("preserves ordinary human actions by hiding the optional entry on an older server", () => {
  setApiInstance(new ApiClient("https://personal.example"));
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  renderWithI18n(<QueryClientProvider client={client}><PersonalWorkIssueEntry scope={collaborationScope(id)} issue={{ ...issue, personal_work_issue_version: undefined }} /></QueryClientProvider>);
  expect(screen.queryByRole("button", { name: "Develop with my Agent" })).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the participant opener mounted when responsibility returns to the creator", async () => {
  setApiInstance(new ApiClient("https://personal.example"));
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ personal_work_issue_version: 1, state: "create" })));
  vi.stubGlobal("fetch", fetcher);
  const otherHandler = { ...issue, handler: { ...issue.handler, user_id: requestId } };
  const layout = (current: CollaborationIssue) => <QueryClientProvider client={client}>
    <PersonalWorkIssueLayout scope={collaborationScope(id)} issue={current}>
      {({ toolbarAction }) => <><button>Participants</button>{toolbarAction}</>}
    </PersonalWorkIssueLayout>
  </QueryClientProvider>;
  const { rerender } = renderWithI18n(layout(otherHandler));
  const opener = screen.getByRole("button", { name: "Participants" });
  opener.focus();
  expect(fetcher).not.toHaveBeenCalled();
  rerender(layout(issue));
  expect(await screen.findByRole("button", { name: "Develop with my Agent" })).toBeVisible();
  expect(opener).toHaveFocus();
  rerender(layout(otherHandler));
  expect(screen.queryByRole("button", { name: "Develop with my Agent" })).toBeNull();
  expect(opener).toHaveFocus();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("searches eligible agents by responsibility, keeps coordination individual, and restores each workspace draft", async () => {
  const user = userEvent.setup();
  setApiInstance(new ApiClient("https://personal.example"));
  const scope = collaborationScope(id);
  const workspaceA = { id: "00000000-0000-4000-8000-000000000010", slug: "development", name: "Development" };
  const workspaceB = { id: "00000000-0000-4000-8000-000000000011", slug: "review", name: "Review" };
  const engineer = { id: "00000000-0000-4000-8000-000000000020", name: "Test engineer", description: "Verify browser keyboard interactions", runtime_id: "runtime", owner_id: id, permission_mode: "private" };
  const lead = { ...engineer, id: "00000000-0000-4000-8000-000000000021", name: "Coordinator", description: "Plan delivery" };
  const reviewer = { ...engineer, id: "00000000-0000-4000-8000-000000000022", name: "Reviewer", description: "Check changes" };
  client.setQueryData(workspaceKeys.list(), [workspaceA, workspaceB]);
  client.setQueryData(workspaceKeys.agents(workspaceA.id), [engineer, lead,
    { ...engineer, id: "unbound", name: "Unbound agent", runtime_id: "" },
    { ...engineer, id: "private", name: "Another owner's agent", owner_id: "someone-else" },
    { ...engineer, id: "archived", name: "Archived agent", archived_at: "2026-01-01" },
  ]);
  client.setQueryData(workspaceKeys.agents(workspaceB.id), [reviewer]);
  for (const workspace of [workspaceA, workspaceB]) {
    client.setQueryData(workspaceKeys.members(workspace.id), [{ user_id: id, role: "owner" }]);
    client.setQueryData(workspaceKeys.squads(workspace.id), workspace === workspaceA
      ? [{ id: "delivery", name: "Delivery squad", description: "Ship changes", leader_id: lead.id }] : []);
  }
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(
    String(url).includes("preview-trigger") ? { triggers: [], total_count: 0 } : String(url).includes("issue-statuses")
      ? { statuses: [statusEntry(new Headers(init?.headers).get("X-Workspace-ID") === workspaceA.id ? "later_a" : "later_b", "backlog")] }
      : { personal_work_issue_version: 1, state: "create" },
  )));
  vi.stubGlobal("fetch", fetcher);
  renderWithI18n(<QueryClientProvider client={client}><PersonalWorkIssueEntry scope={scope} issue={issue} /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "Develop with my Agent" }));
  const dialog = screen.getByRole("dialog", { name: "Create my development issue" });
  const chooseWorkspace = async (name: string) => {
    await user.click(within(dialog).getByRole("button", { name: "Target workspace" }));
    const search = await screen.findByPlaceholderText("Search workspace names or identifiers...");
    await user.type(search, name);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Target workspace" })).toHaveFocus());
  };
  await chooseWorkspace(workspaceA.name);
  await user.click(within(dialog).getByRole("button", { name: "Agent" }));
  const search = await screen.findByPlaceholderText("Search names or responsibilities...");
  expect(screen.queryByRole("button", { name: "AI squads" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Members" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Pin / })).not.toBeInTheDocument();
  expect(screen.queryByText("Unbound agent")).not.toBeInTheDocument();
  expect(screen.queryByText("Another owner's agent")).not.toBeInTheDocument();
  expect(screen.queryByText("Archived agent")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Planning and coordination" }));
  expect(screen.getByRole("button", { name: /Coordinator Squad leader/ })).toBeVisible();
  expect(screen.queryByText(engineer.name)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "All" }));
  await user.type(search, "keyboard");
  await user.keyboard("{Enter}");
  expect(within(dialog).getByRole("button", { name: "Agent" })).toHaveTextContent(engineer.name);
  expect(within(dialog).getByRole("button", { name: "Agent" })).toHaveAccessibleDescription(engineer.name);
  expect(screen.getByTestId(`avatar-${engineer.id}`)).toHaveAttribute("data-workspace", workspaceA.id);
  await user.clear(within(dialog).getByLabelText("Issue title", { exact: true }));
  await user.type(within(dialog).getByLabelText("Issue title", { exact: true }), "Reviewed development draft");
  await user.clear(within(dialog).getByLabelText("Requirements and acceptance criteria"));
  await user.type(within(dialog).getByLabelText("Requirements and acceptance criteria"), "Workspace A requirements");
  await user.click(within(dialog).getByRole("button", { name: "Initial status" }));
  await user.click(await screen.findByRole("option", { name: /^later_a/ }));
  expect(readPersonalWorkForm({ server: scope.server, userId: id, issueId: id }, workspaceA.id)?.agentId).toBe(engineer.id);

  await chooseWorkspace(workspaceB.name);
  expect(within(dialog).getByRole("button", { name: "Agent" })).toHaveTextContent("Choose an Agent");
  await user.click(within(dialog).getByRole("button", { name: "Agent" }));
  expect(screen.queryByText(engineer.name)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Reviewer Agent Check changes/ }));
  await user.click(within(dialog).getByRole("button", { name: "Initial status" }));
  expect(screen.queryByRole("option", { name: /^later_a/ })).not.toBeInTheDocument();
  await user.click(await screen.findByRole("option", { name: /^later_b/ }));
  expect(screen.getByTestId(`avatar-${reviewer.id}`)).toHaveAttribute("data-workspace", workspaceB.id);
  await chooseWorkspace(workspaceA.name);
  expect(within(dialog).getByRole("button", { name: "Agent" })).toHaveTextContent(engineer.name);
  expect(within(dialog).getByLabelText("Issue title", { exact: true })).toHaveValue("Reviewed development draft");
  expect(within(dialog).getByLabelText("Requirements and acceptance criteria")).toHaveValue("Workspace A requirements");
  expect(within(dialog).getByRole("button", { name: "Initial status" })).toHaveAccessibleDescription("later_a");
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes("issue-statuses")).map(([, init]) => ({
    workspaceId: new Headers(init?.headers).get("X-Workspace-ID"),
    workspaceSlug: new Headers(init?.headers).get("X-Workspace-Slug"),
  }))).toEqual(expect.arrayContaining([
    { workspaceId: workspaceA.id, workspaceSlug: "" },
    { workspaceId: workspaceB.id, workspaceSlug: "" },
  ]));
  const previewRequests = fetcher.mock.calls.filter(([url]) => String(url).includes("preview-trigger"));
  expect(previewRequests.map(([, init]) => ({
    workspaceId: new Headers(init?.headers).get("X-Workspace-ID"),
    agentId: JSON.parse(String(init?.body)).assignee_id,
  }))).toEqual(expect.arrayContaining([
    { workspaceId: workspaceA.id, agentId: engineer.id },
    { workspaceId: workspaceB.id, agentId: reviewer.id },
  ]));
  expect(fetcher.mock.calls.some(([url, init]) => String(url).endsWith("my-work-issue") && init?.method === "POST")).toBe(false);
});

// Wire-format matrices belong in core/api/personal-work.test.ts. This suite
// verifies the form's confirmation gate through the real API and pickers.
const testWorkspace = { id: "00000000-0000-4000-8000-000000000030", slug: "personal-a", name: "Personal A" };
const testAgent = { id: "00000000-0000-4000-8000-000000000031", name: "Selected engineer", description: "Implement tasks", runtime_id: "runtime", owner_id: id, permission_mode: "private" };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const zeroPreview = { triggers: [], total_count: 0 };
const positivePreview = { triggers: [{ issue_id: "", agent_id: testAgent.id, source: "assignment" }], total_count: 1 };

async function openSavedForm({ status = "todo", catalog, respond, currentIssue = issue, extraForm = {}, inputsSupported = false }: {
  status?: string;
  catalog?: IssueStatusEntry[];
  currentIssue?: CollaborationIssue; extraForm?: Partial<PersonalWorkForm>; inputsSupported?: boolean;
  respond?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
} = {}) {
  setApiInstance(new ApiClient("https://personal.example"));
  const scope = collaborationScope(id);
  client.setQueryData(workspaceKeys.list(), [testWorkspace]);
  client.setQueryData(workspaceKeys.agents(testWorkspace.id), [testAgent]);
  client.setQueryData(workspaceKeys.members(testWorkspace.id), [{ user_id: id, role: "owner" }]);
  client.setQueryData(workspaceKeys.squads(testWorkspace.id), []);
  if (catalog !== undefined) client.setQueryData(issueStatusKeys.list(testWorkspace.id), { statuses: catalog });
  savePersonalWorkForm({ kind: "form", scope: { server: scope.server, userId: id, issueId: id }, targetWorkspaceId: testWorkspace.id,
    agentId: testAgent.id, title: "Saved development issue", description: "Saved requirements", status, priority: "none", ...extraForm });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => await respond?.(String(url), init)
    ?? json(String(url).includes("/creation-options") ? { human_delivery_version: 1 } : new URL(String(url)).pathname.endsWith(`/collaboration/issues/${id}`) ? currentIssue : String(url).includes("preview-trigger") ? zeroPreview : String(url).includes("issue-statuses") ? { statuses: [] } : String(url).includes("/api/projects") ? { projects: [], total: 0 } : { personal_work_issue_version: 1, ...(inputsSupported ? { personal_work_inputs_version: 1 } : {}), state: "create" }));
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  renderWithI18n(<QueryClientProvider client={client}><PersonalWorkIssueEntry scope={scope} issue={currentIssue} /></QueryClientProvider>);
  await user.click(await screen.findByRole("button", { name: "Develop with my Agent" }));
  await user.click(screen.getByRole("button", { name: "Target workspace" }));
  await user.click(await screen.findByRole("option", { name: "Personal A personal-a" }));
  return { user, scope, fetcher, create: await screen.findByRole("button", { name: "Create and open" }) };
}

it("requires an explicit cross-workspace project choice and final text confirmation before expanded creation", async () => {
  const advanced = { ...issue, personal_work_inputs_version: 1 as const,
    source_structure: { issue_revision: "1", project: { id: "00000000-0000-4000-8000-000000000041", name: "Source-only project" }, parent_issue: null, iteration: null, stage: null } };
  const { user, create, fetcher } = await openSavedForm({ currentIssue: advanced, inputsSupported: true, status: "backlog", catalog: [], respond: (url, init) => {
    if (url.endsWith("my-work-issue") && init?.method === "POST") {
      const input = JSON.parse(String(init.body));
      return json({ ...target, request_id: input.request_id, personal_work_inputs_version: 1,
        work_issue: { ...target.work_issue, workspace_id: testWorkspace.id, project_id: null },
        inputs_receipt: { version: 1, issue_id: id, request_id: input.request_id, outcome: "created", code: "work_issue_created" } }, 201);
    }
    return undefined;
  } });
  await screen.findByText("Only the issue will be created; the Agent will not be triggered.");
  expect(screen.getByRole("combobox", { name: "Target project" })).toHaveTextContent("Choose a project or no project");
  expect(create).toBeDisabled();
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Target project" })).toBeEnabled());
  await user.click(screen.getByRole("combobox", { name: "Target project" }));
  await user.click(await screen.findByRole("option", { name: "No project for now" }));
  await user.click(screen.getByRole("checkbox", { name: "I reviewed the target project and final task text." }));
  expect(create).toBeEnabled();
  await user.type(screen.getByLabelText("Requirements and acceptance criteria"), " plus my edits");
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "I reviewed the target project and final task text." }));
  await user.click(create);
  await waitFor(() => expect(navigation.push).toHaveBeenCalledOnce());
  const writes = fetcher.mock.calls.filter(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({ target_workspace_id: testWorkspace.id, project_id: null, source_refs: [], description: "Saved requirements plus my edits" });
  expect(new Headers(writes[0]?.[1]?.headers).get("X-Multica-Personal-Work-Inputs-Version")).toBe("1");
});

it("preselects a readable source project only in the same workspace", async () => {
  const projectId = "00000000-0000-4000-8000-000000000041";
  client.setQueryData(projectKeys.list(testWorkspace.id), { projects: [{ id: projectId, workspace_id: testWorkspace.id, title: "Source project" }], total: 1 });
  const sameSpace = { ...issue, personal_work_inputs_version: 1 as const, source_workspace: { ...issue.source_workspace, id: testWorkspace.id },
    source_structure: { issue_revision: "1", project: { id: projectId, name: "Source project" }, parent_issue: null, iteration: null, stage: null } };
  const { scope, create } = await openSavedForm({ currentIssue: sameSpace, inputsSupported: true, catalog: [] });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Target project" })).toHaveTextContent("Source project"));
  expect(readPersonalWorkForm({ ...scope, issueId: id }, testWorkspace.id)?.projectId).toBe(projectId);
  expect(create).toBeDisabled();
});

it("preserves advanced drafts and blocks submission when inputs support disappears", async () => {
  const { scope, create, fetcher } = await openSavedForm({ catalog: [], extraForm: { projectId: null, sourceRefs: [{ kind: "memory", version: "7", sha256: "a".repeat(64) }], sourceObservedVersions: ["7"] } });
  expect(await screen.findByText("This server cannot create issues with project or source selections. Your selections and text are kept.")).toBeVisible();
  expect(create).toBeDisabled();
  expect(readPersonalWorkForm({ ...scope, issueId: id }, testWorkspace.id)).toMatchObject({ description: "Saved requirements", projectId: null, sourceRefs: [{ kind: "memory", version: "7" }] });
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST")).toBe(false);
});

it("retains an unavailable selected project instead of silently choosing no project", async () => {
  const projectId = "00000000-0000-4000-8000-000000000041";
  const { scope, create } = await openSavedForm({ currentIssue: { ...issue, personal_work_inputs_version: 1 }, inputsSupported: true, catalog: [], extraForm: { projectId } });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Target project" })).toBeEnabled());
  expect(screen.getByRole("combobox", { name: "Target project" })).toHaveTextContent("The selected project is unavailable");
  expect(create).toBeDisabled();
  expect(readPersonalWorkForm({ ...scope, issueId: id }, testWorkspace.id)).toMatchObject({ projectId, description: "Saved requirements" });
});

it("allows built-in fallback only after a strict preview and preserves the current status", async () => {
  const { create, fetcher } = await openSavedForm({ status: "backlog", catalog: [] });
  expect(await screen.findByText("Only the issue will be created; the Agent will not be triggered.")).toBeVisible();
  expect(screen.getByText("Showing built-in statuses. Refresh to load custom statuses.")).toBeVisible();
  expect(create).toBeEnabled();
  expect(screen.getByRole("button", { name: "Initial status" })).toHaveAccessibleDescription("Backlog");
  expect(fetcher.mock.calls.filter(([url]) => url.includes("preview-trigger")).map(([, init]) => JSON.parse(String(init?.body)).status)).toEqual(["backlog"]);
});

it.each([{ catalog: [] }, { catalog: [statusEntry("different")] }])("retains an unconfirmed custom draft through fallback or missing catalog entries (%j)", async ({ catalog }) => {
  const { user, create, fetcher } = await openSavedForm({ status: "waiting_custom", catalog });
  expect(await screen.findByText("The original initial status could not be confirmed. Refresh the status list or choose another status.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Initial status" })).toHaveAccessibleDescription("waiting_custom");
  expect(screen.queryByText("The original initial status is no longer available. Choose another status.")).not.toBeInTheDocument();
  expect(create).toBeDisabled();
  expect(fetcher.mock.calls.some(([url]) => url.includes("preview-trigger"))).toBe(false);
  await user.click(screen.getByRole("button", { name: "Initial status" }));
  await user.click(screen.getByRole("option", { name: /^Todo/ }));
  await waitFor(() => expect(create).toBeEnabled());
});

it("keeps an archived custom value visible but requires a new available status", async () => {
  const { user, create } = await openSavedForm({ status: "retired", catalog: [statusEntry("retired", "backlog", "2026-12-01")] });
  expect(await screen.findByText("The original initial status is no longer available. Choose another status.")).toBeVisible();
  expect(create).toBeDisabled();
  expect(screen.getByRole("button", { name: "Initial status" })).toHaveAccessibleDescription("retired");
  await user.click(screen.getByRole("button", { name: "Initial status" }));
  expect(screen.queryByRole("option", { name: /^retired/ })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Create my development issue" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Initial status" })).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Create my development issue" })).not.toBeInTheDocument());
});

it("blocks while the catalog loads, then offers recovery when it fails", async () => {
  let resolveCatalog!: (value: Response) => void;
  let reads = 0;
  const { user, create, fetcher } = await openSavedForm({ respond: (url) => {
    if (url.includes("issue-statuses")) return ++reads === 1 ? new Promise<Response>((resolve) => { resolveCatalog = resolve; }) : json({ statuses: [] });
    return undefined;
  } });
  expect(screen.getByText("Loading statuses...")).toBeVisible();
  expect(create).toBeDisabled();
  expect(fetcher.mock.calls.some(([url]) => url.includes("preview-trigger"))).toBe(false);
  await act(async () => resolveCatalog(json({ error: "unavailable" }, 503)));
  expect(await screen.findByText("Could not load statuses. Refresh the list before creating.")).toBeVisible();
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Refresh statuses" }));
  await waitFor(() => expect(create).toBeEnabled());
});

it.each([{}, { ...positivePreview, blocked: [{ issue_id: id, reason_code: "future_reason" }] }])("does not interpret an unconfirmed preview as zero and retries only the preview (%j)", async (invalid) => {
  let reads = 0;
  const { user, create, fetcher } = await openSavedForm({ catalog: [], respond: (url) => url.includes("preview-trigger") ? json(++reads === 1 ? invalid : zeroPreview) : undefined });
  expect(await screen.findByText("The creation outcome could not be confirmed. Retry the preview before creating.")).toBeVisible();
  expect(screen.queryByText("Only the issue will be created; the Agent will not be triggered.")).not.toBeInTheDocument();
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Retry preview" }));
  await waitFor(() => expect(create).toBeEnabled());
  expect(fetcher.mock.calls.filter(([url]) => url.includes("preview-trigger"))).toHaveLength(2);
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST")).toBe(false);
});

it("does not let a late previous-status preview enable submission for the current status", async () => {
  const replies = new Map<string, (value: Response) => void>();
  const { user, create } = await openSavedForm({ catalog: [], respond: (url, init) => url.includes("preview-trigger")
    ? new Promise<Response>((resolve) => { replies.set(JSON.parse(String(init?.body)).status, resolve); }) : undefined });
  expect(create).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Initial status" }));
  await user.click(screen.getByRole("option", { name: /^Backlog/ }));
  await waitFor(() => expect(replies.has("backlog")).toBe(true));
  await act(async () => replies.get("todo")!(json(positivePreview)));
  expect(create).toBeDisabled();
  expect(screen.getByText("Checking whether creation will trigger the Agent...")).toBeVisible();
  expect(screen.queryByText("Creating this issue will trigger the Agent under the ordinary issue rules.")).not.toBeInTheDocument();
  await act(async () => replies.get("backlog")!(json(zeroPreview)));
  await waitFor(() => expect(create).toBeEnabled());
  expect(screen.getByText("Only the issue will be created; the Agent will not be triggered.")).toBeVisible();
});

it("waits for the newly selected Agent even when the previous Agent's preview arrives later", async () => {
  const replies = new Map<string, (value: Response) => void>();
  const { user, create, fetcher } = await openSavedForm({ catalog: [], respond: (url, init) => url.includes("preview-trigger")
    ? new Promise<Response>((resolve) => { replies.set(JSON.parse(String(init?.body)).assignee_id, resolve); }) : undefined });
  const secondAgent = { ...testAgent, id: "00000000-0000-4000-8000-000000000032", name: "Second engineer" };
  act(() => { client.setQueryData(workspaceKeys.agents(testWorkspace.id), [testAgent, secondAgent]); });
  await user.click(screen.getByRole("button", { name: "Agent" }));
  await user.type(await screen.findByPlaceholderText("Search names or responsibilities..."), secondAgent.name);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(replies.has(secondAgent.id)).toBe(true));
  await act(async () => replies.get(testAgent.id)!(json(positivePreview)));
  expect(create).toBeDisabled();
  expect(screen.getByRole("button", { name: "Agent" })).toHaveAccessibleDescription(secondAgent.name);
  expect(screen.getByText("Checking whether creation will trigger the Agent...")).toBeVisible();
  expect(screen.queryByText("Creating this issue will trigger the Agent under the ordinary issue rules.")).not.toBeInTheDocument();
  await act(async () => replies.get(secondAgent.id)!(json(zeroPreview)));
  await waitFor(() => expect(create).toBeEnabled());
  expect(screen.getByText("Only the issue will be created; the Agent will not be triggered.")).toBeVisible();
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST")).toBe(false);
});

it("removes the creation form after workspace access is denied and restores its saved draft after recovery", async () => {
  let denied = true;
  const { user, create, scope, fetcher } = await openSavedForm({ catalog: [], respond: (url) => new URL(url).pathname === "/api/workspaces"
    ? denied ? json({ error: "forbidden" }, 403) : json([testWorkspace]) : undefined });
  await waitFor(() => expect(create).toBeEnabled());
  await user.clear(screen.getByLabelText("Issue title", { exact: true }));
  await user.type(screen.getByLabelText("Issue title", { exact: true }), "Keep this draft after access recovery");
  await act(async () => { await client.invalidateQueries({ queryKey: workspaceKeys.list(), exact: true }); });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Create and open" })).not.toBeInTheDocument());
  expect(readPersonalWorkForm({ server: scope.server, userId: id, issueId: id }, testWorkspace.id)?.title).toBe("Keep this draft after access recovery");
  await user.click(screen.getByRole("button", { name: "Target workspace" }));
  expect(await screen.findByText("Could not load workspaces. Try again.")).toBeVisible();
  expect(screen.queryByRole("option", { name: "Personal A personal-a" })).not.toBeInTheDocument();
  denied = false;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Create and open" })).toBeEnabled());
  expect(screen.getByLabelText("Issue title", { exact: true })).toHaveValue("Keep this draft after access recovery");
  expect(screen.getByRole("button", { name: "Agent" })).toHaveAccessibleDescription(testAgent.name);
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST")).toBe(false);
});

it("shows a blocked preview without exposing an unknown reason or inventing a creation ban", async () => {
  const { create } = await openSavedForm({ catalog: [], respond: (url) => url.includes("preview-trigger") ? json({ ...zeroPreview, blocked: [{ issue_id: id, reason_code: "future_reason" }] }) : undefined });
  expect(await screen.findByText("The current configuration prevents the Agent from being triggered.")).toBeVisible();
  expect(screen.queryByText("future_reason")).not.toBeInTheDocument();
  expect(create).toBeEnabled();
});

it("freezes all creation fields and navigates only after the original create response is confirmed", async () => {
  let resolveCreation!: (value: Response) => void;
  let submitted: Record<string, unknown> | undefined;
  const { user, create, fetcher } = await openSavedForm({ status: "backlog", catalog: [], respond: (url, init) => {
    if (url.endsWith("my-work-issue") && init?.method === "POST") {
      submitted = JSON.parse(String(init.body));
      return new Promise<Response>((resolve) => { resolveCreation = resolve; });
    }
    return undefined;
  } });
  await waitFor(() => expect(create).toBeEnabled());
  await user.dblClick(create);
  await waitFor(() => expect(submitted).toBeDefined());
  expect(submitted).toMatchObject({ status: "backlog", agent_id: testAgent.id, target_workspace_id: testWorkspace.id });
  expect(screen.getByRole("button", { name: "Target workspace" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Agent" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Initial status" })).toBeDisabled();
  expect(screen.getByLabelText("Issue title", { exact: true })).toBeDisabled();
  expect(navigation.push).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([url, init]) => url.endsWith("my-work-issue") && init?.method === "POST")).toHaveLength(1);
  await act(async () => resolveCreation(json({ ...target, request_id: submitted?.request_id, work_issue: { ...target.work_issue, workspace_id: testWorkspace.id } })));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/development/issues/${id}`));
});

it("hides the agent development trigger when the collaboration issue is closed", async () => {
  setApiInstance(new ApiClient("https://personal.example"));
  const scope = collaborationScope(id);
  const fetcher = vi.fn(async () => json({ personal_work_issue_version: 1, state: "create" }));
  vi.stubGlobal("fetch", fetcher);
  renderWithI18n(<QueryClientProvider client={client}><PersonalWorkIssueEntry scope={scope} issue={{ ...issue, status: "done", status_category: "done" }} /></QueryClientProvider>);
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "Develop with my Agent" })).not.toBeInTheDocument();
});

it.each([false, true])("syncs a todo collaboration issue to in_progress after creating a development issue (failSync: %s)", async (failSync) => {
  const statusVersion = "c".repeat(64);
  const todoIssue: CollaborationIssue = {
    ...issue,
    creator: { ...issue.creator, user_id: "00000000-0000-4000-8000-000000000099" },
    status: "todo",
    status_category: "todo",
    capabilities: { ...issue.capabilities, change_status: true, complete: false },
  };
  const { user, create, fetcher } = await openSavedForm({
    currentIssue: todoIssue,
    status: "backlog",
    catalog: [],
    respond: (url, init) => {
      if (url.includes("status-options")) return json({ action: "change_status", status_options_version: statusVersion, default_status: "todo", options: [{ key: "todo", name: "Todo", category: "todo" }, { key: "in_progress", name: "In Progress", category: "in_progress" }] });
      if (url.endsWith("my-work-issue") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return json({ ...target, request_id: body.request_id, work_issue: { ...target.work_issue, workspace_id: testWorkspace.id } });
      }
      if (new URL(String(url)).pathname.endsWith(`/collaboration/issues/${id}`) && init?.method === "PATCH") {
        if (failSync) return json({ code: "stale_revision" }, 409);
        return json({ code: "status_changed", status: 200, collaboration_revision: "2" });
      }
      return undefined;
    },
  });
  const checkbox = await screen.findByRole("checkbox", { name: /Also mark this collaboration issue as "In progress"/ });
  expect(checkbox).toBeChecked();
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/development/issues/${id}`));
  const patchCalls = fetcher.mock.calls.filter(([url, init]) => new URL(String(url)).pathname.endsWith(`/collaboration/issues/${id}`) && init?.method === "PATCH");
  expect(patchCalls).toHaveLength(1);
  expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toMatchObject({ status: "in_progress", status_options_version: statusVersion });
});

it("marks required fields explicitly and guides the user through remaining required items", async () => {
  const { user, create } = await openSavedForm({ currentIssue: { ...issue, personal_work_inputs_version: 1 }, inputsSupported: true, status: "backlog", catalog: [] });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Target project" })).toBeEnabled());
  expect(screen.getByRole("button", { name: "Target workspace" })).toHaveAttribute("aria-required", "true");
  expect(screen.getByRole("combobox", { name: "Target project" })).toHaveAttribute("aria-required", "true");
  expect(screen.getByRole("button", { name: "Agent" })).toHaveAttribute("aria-required", "true");
  expect(screen.getByRole("button", { name: "Initial status" })).toHaveAttribute("aria-required", "true");
  expect(screen.getByLabelText("Issue title", { exact: true })).toHaveAttribute("aria-required", "true");
  expect(screen.getByText("4/6 required")).toBeVisible();
  expect(screen.getByText("Select a target project (or choose no project) before confirming.")).toBeVisible();
  expect(screen.getByText(/Remaining required:.*Target project.*Final text for the development issue/)).toBeVisible();
  expect(create).toBeDisabled();

  await user.click(screen.getByRole("combobox", { name: "Target project" }));
  await user.click(await screen.findByRole("option", { name: "No project for now" }));
  expect(screen.getByText("5/6 required")).toBeVisible();
  expect(screen.queryByText("Select a target project (or choose no project) before confirming.")).not.toBeInTheDocument();

  await user.click(screen.getByRole("checkbox", { name: "I reviewed the target project and final task text." }));
  expect(screen.getByText("Ready to create")).toBeVisible();
  expect(screen.queryByText(/Remaining required:/)).not.toBeInTheDocument();
  expect(create).toBeEnabled();
});
