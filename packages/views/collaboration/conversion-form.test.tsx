import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { collaborationScope, openConversion, useConversionOverlayStore } from "@multica/core/collaboration";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import { renderWithI18n } from "../test/i18n";
import { CollaborationConversionEntry } from "./conversion-form";
import { CollaborationConversionOverlayHost } from "./conversion-overlay-host";
import { FeedbackModalHost } from "../modals/registry";
// Pure wire, persistence, original-key and identity matrices live in core conversion*.test.ts;
// pure blocker/error resolution matrices live in conversion-blockers.test.ts.
const actor = "00000000-0000-4000-8000-000000000001", source = "00000000-0000-4000-8000-000000000002", issue = "00000000-0000-4000-8000-000000000003", prep = "00000000-0000-4000-8000-000000000005";
vi.mock("@multica/core/auth", () => ({ useAuthStore: Object.assign((selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: "00000000-0000-4000-8000-000000000001" } }), { getState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }) }) }));
vi.mock("./account-picker", () => ({ CollaborationAccountPicker: ({ label }: { label: string }) => <button>{label}</button> }));
const identity = { protocol_version: 1, actor_user_id: actor, source_workspace_id: source, issue_id: issue };
const totals = { description: 1, comments: 0, files: 0, child_summaries: 0, file_bytes: 0 };
const options = { ...identity, conversion_version: 1, human_delivery_version: 1, source: { id: source, name: "Source workspace", slug: "source" }, expected_issue_revision: "1", admission_status: "accepted", status: "todo", status_category: "todo", eligible: true, mode: "convert", blockers: [], snapshot_token: "source", snapshot_expires_at: "2026-12-04T13:00:00Z", original_creator: { type: "agent", id: actor, name: "Original author", avatar_url: null }, initiator: { user_id: actor, name: "Dispatcher", avatar_url: "", external: false }, source_structure: { issue_revision: "1", project: null, parent_issue: null, iteration: null, stage: null }, material_totals: totals, acceptance_context: null };
const prepared = { ...identity, preparation_id: prep, preparation_revision: "1", state: "ready", expected_issue_revision: "1", source_snapshot_token: "source", expires_at: "2026-12-04T13:00:00Z", material_totals: totals, prepared_files: 0, blocked_files: 0, pending_files: 0, prepared_bytes: 0, confirmed_snapshot_token: "ready", active_operation_request_id: null, reason_code: null };
const clients: QueryClient[] = [];
afterEach(() => { useConversionOverlayStore.setState({ target: null, open: false }); clients.splice(0).forEach(c => c.clear()); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function backend(commit?: (requestId: string) => Promise<Response>) {
  return vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input), path = url.pathname;
    const requestId = new Headers(init?.headers).get("Idempotency-Key")!;
    if (path.endsWith("/options")) return json(options);
    if (path.endsWith("/materials")) {
      const section = url.searchParams.get("section")!;
      return json({ ...identity, snapshot_token: url.searchParams.get("snapshot_token"), section, total: section === "description" ? 1 : 0, items: section === "description" ? [{ issue_id: issue, title: "Original task", description: "Whole original description" }] : [], next_cursor: null, complete: true });
    }
    if (path.endsWith("/preparations") && init?.method === "POST") return json({ ...identity, request_id: requestId, operation_kind: "preparation_create", outcome: "preparation_created", code: "preparation_created", preparation_id: prep, preparation_revision: "1", preparation_state: "ready" }, 201);
    if (path.endsWith(`/preparations/${prep}`)) return json(prepared);
    if (path.endsWith("/collaboration-conversion") && init?.method === "POST") return commit ? commit(requestId) : json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "converted", code: "issue_converted", mode: "convert", preparation_id: prep, event_id: prep, event_seq: "1", issue_revision: "2", collaboration_revision: "1" });
    if (path.endsWith("/result")) return json({ ...identity, request_id: path.split("/").at(-2), operation_kind: "conversion_commit", preparation_id: prep, code: "operation_incomplete" }, 202);
    throw new Error(`Unexpected ${path}`);
  });
}
function mount(locale: "en" | "zh-Hans" = "en") {
  setApiInstance(new ApiClient("https://server.test")); const scope = collaborationScope(actor); const navigate = vi.fn();
  const navigation: NavigationAdapter = { push: navigate, replace: vi.fn(), back: vi.fn(), pathname: "/source/issues", searchParams: new URLSearchParams(), hash: "", getShareableUrl: path => path };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  function Harness() { const [open, setOpen] = useState(true); return <><button onClick={() => setOpen(true)}>Reopen</button><CollaborationConversionEntry scope={scope} sourceId={source} issueId={issue} open={open} onOpenChange={setOpen} /></>; }
  return { ...renderWithI18n(<NavigationProvider value={navigation}><QueryClientProvider client={client}><Harness /></QueryClientProvider></NavigationProvider>, { locale }), navigate };
}
async function prepare(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("Whole original description");
  const button = screen.getByRole("button", { name: "Prepare shared materials" });
  await waitFor(() => expect(button).toBeEnabled()); await user.click(button);
  await screen.findByRole("checkbox", { name: "I reviewed and confirm sharing all task materials" });
}
it("reviews all materials, then confirms self dispatch using the same task", async () => {
  const fetcher = backend(); vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); const { navigate } = mount();
  await prepare(user);
  const confirmation = screen.getByRole("checkbox").closest("label")?.parentElement;
  expect(confirmation).toHaveTextContent("Recipient: Assign to me");
  expect(screen.getByRole("button", { name: "Cancel unsubmitted preparation" }).closest("footer")).toBeNull();
  const confirm = screen.getByRole("checkbox"); await waitFor(() => expect(confirm).toBeEnabled()); await user.click(confirm);
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByRole("heading", { name: "Dispatched as collaboration" });
  expect(screen.getByText("You will handle the task, record the result, and complete formal self-acceptance.")).toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Open collaboration" })); expect(navigate).toHaveBeenCalled();
});
it("close and Escape preserve an unknown commit; reopening does not create a new dispatch", async () => {
  const fetcher = backend(async () => { throw new Error("offline"); }); vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); const { navigate } = mount();
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByRole("button", { name: "Check original result" });
  await user.keyboard("{Escape}"); await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Reopen" })); await screen.findByRole("button", { name: "Check original result" });
  expect(screen.queryByRole("button", { name: "Confirm and dispatch" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Close" })); await user.click(screen.getByRole("button", { name: "Reopen" }));
  await user.click(await screen.findByRole("button", { name: "Check original result" })); await screen.findByText("The original request is still processing.");
  expect(fetcher.mock.calls.filter(([url, init]) => url.endsWith("/collaboration-conversion") && init?.method === "POST")).toHaveLength(1);
  expect(navigate).not.toHaveBeenCalled();
});
it("removes restricted materials on authoritative source denial, retaining original-result recovery", async () => {
  let denied = false;
  const base = backend(async () => { throw new Error("lost commit"); });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (denied && url.endsWith("/options")) return json({ code: "not_found" }, 403);
    return base(url, init);
  });
  vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); mount();
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" })); await screen.findByRole("button", { name: "Check original result" });
  await user.click(screen.getByRole("button", { name: "Close" })); denied = true;
  await user.click(screen.getByRole("button", { name: "Reopen" }));
  await screen.findByText("Task materials are no longer available. You can still check your own content-free result.");
  expect(screen.queryByText("Whole original description")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Original task" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Recipient" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Check original result" })).toBeEnabled();
});
it("a material conflict removes confirmation and requires explicit current review", async () => {
  let stale = true;
  const base = backend(); vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (stale && parsed.pathname.endsWith("/materials") && parsed.searchParams.get("snapshot_token") === "ready") return json({ code: "preparation_stale" }, 409);
    return base(url, init);
  }));
  const user = userEvent.setup(); mount();
  await screen.findByText("Whole original description"); await waitFor(() => expect(screen.getByRole("button", { name: "Prepare shared materials" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Prepare shared materials" }));
  await screen.findByText("The materials or source settings changed. Review the updated content and confirm again.");
  expect(screen.queryByRole("button", { name: "Confirm and dispatch" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  stale = false;
  await user.click(screen.getByRole("button", { name: "Review current materials" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Prepare shared materials" })).toBeEnabled());
});
it("a late success after close stays closed and never navigates", async () => {
  let complete!: (value: Response) => void;
  let requestId = "";
  const fetcher = backend(id => { requestId = id; return new Promise<Response>(resolve => { complete = resolve; }); });
  vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); const { navigate } = mount();
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" })); await waitFor(() => expect(complete).toBeDefined());
  await user.click(screen.getByRole("button", { name: "Close" }));
  complete(json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "converted", code: "issue_converted", mode: "convert", preparation_id: prep, event_id: prep, event_seq: "1", issue_revision: "2", collaboration_revision: "1" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument()); expect(navigate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Reopen" })); await screen.findByRole("heading", { name: "Dispatched as collaboration" }); expect(navigate).not.toHaveBeenCalled();
});

it.each(["workspace", "account after source loss"] as const)("restores original commit recovery after a %s shell reload", async shell => {
  let committed = false;
  let requestId = "";
  const receipt = () => ({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "converted", code: "issue_converted", mode: "convert", preparation_id: prep, event_id: prep, event_seq: "1", issue_revision: "2", collaboration_revision: "1" });
  const base = backend(async id => { requestId = id; committed = true; throw new Error("lost commit response"); });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (committed && url.endsWith("/options")) return shell === "account after source loss" ? json({ code: "not_found" }, 403)
      : json({ ...options, eligible: false, blockers: ["issue_already_collaboration"], snapshot_token: null, snapshot_expires_at: null, material_totals: null });
    if (url.endsWith("/result")) return json(receipt());
    return base(url, init);
  });
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup(); const original = mount();
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByRole("button", { name: "Check original result" });
  original.unmount(); useConversionOverlayStore.setState({ target: null, open: false });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  const navigation: NavigationAdapter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/source/issues", searchParams: new URLSearchParams(), hash: "", getShareableUrl: path => path };
  renderWithI18n(<NavigationProvider value={navigation}><QueryClientProvider client={client}>{shell === "workspace" ? <CollaborationConversionOverlayHost /> : <FeedbackModalHost />}</QueryClientProvider></NavigationProvider>);
  await screen.findByRole("dialog");
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Check original result" }));
  await user.click(await screen.findByRole("button", { name: "Check original result" }));
  await screen.findByRole("heading", { name: "Dispatched as collaboration" });
  if (shell === "account after source loss") {
    expect(screen.queryByText("Whole original description")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open collaboration" })).toBeDisabled();
  }
  expect(fetcher.mock.calls.filter(([url, init]) => url.endsWith("/collaboration-conversion") && init?.method === "POST")).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});
it("does not mount query or storage owners for unopened row entries", () => {
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  setApiInstance(new ApiClient("https://server.test"));
  const client = new QueryClient(); clients.push(client);
  renderWithI18n(<QueryClientProvider client={client}><CollaborationConversionEntry scope={collaborationScope(actor)} sourceId={source} issueId={issue} open={false} onOpenChange={vi.fn()} /></QueryClientProvider>);
  expect(fetcher).not.toHaveBeenCalled();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});
it("does not expose preparation or submission when the server lacks conversion capability", async () => {
  const base = backend(); vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options") ? json({ ...options, conversion_version: undefined }) : base(url, init)));
  mount();
  await screen.findByText("Conversion is unavailable. Ordinary task actions remain available.");
  expect(screen.queryByRole("button", { name: "Prepare shared materials" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm and dispatch" })).not.toBeInTheDocument();
});

it("preserves edited acceptance values after a transient options failure and retry", async () => {
  let unavailable = false;
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [{ key: "todo", name: "Todo", category: "todo" }], labels: [], properties: [],
      source_options: { projects: [], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "none", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options")
    ? unavailable ? json({ code: "unavailable" }, 503) : json(triageOptions) : base(url, init)));
  const user = userEvent.setup(); mount();
  await user.click(await screen.findByRole("combobox", { name: "Priority" }));
  await user.click(await screen.findByRole("option", { name: "High" }));
  await user.click(screen.getByText("Dates and labels"));
  await user.type(screen.getByLabelText("Start date"), "2026-12-05");
  await user.click(screen.getByRole("button", { name: "Close" })); unavailable = true;
  await user.click(screen.getByRole("button", { name: "Reopen" }));
  await screen.findByRole("alert");
  expect(screen.queryByText("Task materials are no longer available. You can still check your own content-free result.")).not.toBeInTheDocument();
  unavailable = false;
  await user.click(screen.getByRole("button", { name: "Review current materials" }));
  expect(await screen.findByRole("combobox", { name: "Priority" })).toHaveTextContent("High");
  expect(screen.getByLabelText("Start date")).toHaveValue("2026-12-05");
});

it("shows project icons beside names in the acceptance field and its options", async () => {
  const projectId = "00000000-0000-4000-8000-000000000077";
  const project = { id: projectId, name: "Icon project", icon: "icon:rocket" };
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [{ key: "todo", name: "Todo", category: "todo" }], labels: [], properties: [],
      source_options: { projects: [project], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "none", project_id: projectId, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options") ? json(triageOptions) : base(url, init)));
  const user = userEvent.setup(); mount();
  const field = await screen.findByRole("combobox", { name: "Project" });
  expect(field).toHaveTextContent("Icon project");
  expect(field.querySelector("svg.lucide-rocket")).not.toBeNull();
  await user.click(field);
  const projectOption = await screen.findByRole("option", { name: "Icon project" });
  expect(projectOption.querySelector("svg.lucide-rocket")).not.toBeNull();
  const noneOption = screen.getAllByRole("option", { name: "None" })
    .find(option => option.querySelector("svg.lucide-folder-kanban"));
  if (!noneOption) throw new Error("Project None option with its icon was not rendered");
  expect(noneOption.querySelector("svg.lucide-folder-kanban")).not.toBeNull();
  await user.click(noneOption);
  expect(field).toHaveTextContent("None");
  expect(field.querySelector("svg.lucide-folder-kanban")).not.toBeNull();
});

it("explains an active execution blocker without exposing dispatch controls", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ ...options, eligible: false, blockers: ["conversion_execution_pending"],
    snapshot_token: null, snapshot_expires_at: null, material_totals: null })));
  mount();
  await screen.findByText("Ordinary execution has not finished.");
  expect(screen.queryByRole("button", { name: "Prepare shared materials" })).not.toBeInTheDocument();
});

it("names the refused field and keeps the prepared task available for explicit correction", async () => {
  const fetcher = backend(async requestId => json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "rejected", code: "invalid_request", mode: "convert", preparation_id: prep,
    field_errors: [{ field: "handler_user_id", code: "unavailable" }] }, 400));
  vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); mount();
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByText("Recipient: A required or selected source value is unavailable.");
  expect(screen.getByRole("button", { name: "Recipient" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Confirm and dispatch" })).toBeDisabled();
  expect(fetcher.mock.calls.filter(([url, init]) => url.endsWith("/collaboration-conversion") && init?.method === "POST")).toHaveLength(1);
});

it("keeps the shell-owned success visible when the ordinary source view is replaced", async () => {
  vi.stubGlobal("fetch", backend()); setApiInstance(new ApiClient("https://server.test")); const scope = collaborationScope(actor);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client);
  const navigation: NavigationAdapter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/source/issues", searchParams: new URLSearchParams(), hash: "", getShareableUrl: path => path };
  let reclassify!: () => void;
  function Shell() { const [ordinary, setOrdinary] = useState(true); reclassify = () => setOrdinary(false); return <>{ordinary && <button onClick={() => openConversion(scope, source, issue)}>Source convert action</button>}<CollaborationConversionOverlayHost /></>; }
  renderWithI18n(<NavigationProvider value={navigation}><QueryClientProvider client={client}><Shell /></QueryClientProvider></NavigationProvider>);
  const user = userEvent.setup(); await user.click(screen.getByRole("button", { name: "Source convert action" }));
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled()); await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByRole("heading", { name: "Dispatched as collaboration" });
  act(() => reclassify());
  expect(screen.queryByText("Source convert action")).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Dispatched as collaboration" })).toBeVisible();
  expect(screen.getByText("You will handle the task, record the result, and complete formal self-acceptance.")).toBeVisible();
});

it("reports truthful iteration preservation and triage join facts across all four V05 branches", async () => {
  const iterId = "00000000-0000-4000-8000-000000000099";
  const iterSummary = { id: iterId, name: "Sprint 12", status: "active", revision: "1" };
  const acceptanceContext = {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: {
      default_status: "todo",
      statuses: [{ key: "todo", name: "Todo", category: "todo" }],
      labels: [],
      properties: [],
      source_options: { projects: [], parents: [], parents_truncated: false, iterations: [iterSummary], iterations_enabled: true },
    },
    defaults: { status: "todo", priority: "none", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  };
  const cases = [
    {
      name: "convert with existing iteration",
      opts: { ...options, source_structure: { ...options.source_structure, iteration: iterSummary } },
      mode: "convert" as const,
      expected: "The original task number, project and existing iteration (Sprint 12) are preserved.",
    },
    {
      name: "convert without iteration",
      opts: options,
      mode: "convert" as const,
      expected: "The original task number and project are preserved. No iteration is scheduled.",
    },
    {
      name: "triage accept_and_convert joining iteration",
      opts: { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: { ...acceptanceContext, defaults: { ...acceptanceContext.defaults, current_iteration_id: iterId, expected_iteration_revision: "1" } } },
      postOpts: { ...options, admission_status: "accepted", mode: "convert", eligible: false, blockers: ["issue_already_collaboration"], snapshot_token: null, snapshot_expires_at: null, material_totals: null, source_structure: { ...options.source_structure, iteration: iterSummary }, acceptance_context: null },
      mode: "accept_and_convert" as const,
      expected: "The original task number is preserved. Joined iteration: Sprint 12.",
    },
    {
      name: "triage accept_and_convert without iteration",
      opts: { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: acceptanceContext },
      postOpts: { ...options, admission_status: "accepted", mode: "convert", eligible: false, blockers: ["issue_already_collaboration"], snapshot_token: null, snapshot_expires_at: null, material_totals: null, acceptance_context: null },
      mode: "accept_and_convert" as const,
      expected: "The original task number is preserved. No iteration was scheduled.",
    },
  ];
  for (const tc of cases) {
    let committed = false;
    const base = backend(async (requestId) => {
      committed = true;
      return json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "converted", code: "issue_converted", mode: tc.mode, preparation_id: prep, event_id: prep, event_seq: "1", issue_revision: "2", collaboration_revision: "1" });
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/options")) return json(committed && tc.postOpts ? tc.postOpts : tc.opts);
      return base(url, init);
    }));
    const user = userEvent.setup();
    const view = mount();
    await prepare(user);
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled());
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
    await screen.findByRole("heading", { name: "Dispatched as collaboration" });
    expect(screen.getByText(tc.expected), tc.name).toBeInTheDocument();
    view.unmount();
    clients.splice(0).forEach(c => c.clear());
    localStorage.clear();
  }
});

it("keeps empty materials compact and gates preparation on collapsed material pages", async () => {
  const base = backend();
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/materials") && url.searchParams.get("section") === "child_summaries") {
      const last = url.searchParams.has("cursor");
      return json({ ...identity, snapshot_token: url.searchParams.get("snapshot_token"), section: "child_summaries", total: 2,
        items: [{ id: last ? prep : issue, identifier: last ? "CHILD-2" : "CHILD-1", title: last ? "Second child" : "First child", can_open: false }], next_cursor: last ? null : "next", complete: last });
    }
    return base(input, init);
  });
  vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); mount();
  await screen.findByRole("heading", { name: "Original task" });
  expect(screen.getByText("Attachments").closest("details")).toBeNull();
  expect(screen.getByText("Historical comments").closest("details")).toBeNull();
  const child = screen.getByText("Shared child summaries").closest("details");
  expect(child).not.toHaveAttribute("open");
  expect(screen.getByRole("button", { name: "Prepare shared materials" })).toBeDisabled();
  await user.click(screen.getByText("Shared child summaries"));
  await user.click(screen.getByRole("button", { name: "Load more" }));
  await screen.findByText("CHILD-2 · Second child");
  await user.click(screen.getByText("Shared child summaries"));
  expect(child).not.toHaveAttribute("open");
  await waitFor(() => expect(screen.getByRole("button", { name: "Prepare shared materials" })).toBeEnabled());
  expect(new Set(fetcher.mock.calls.filter(([url]) => url.includes("/materials")).map(([url]) => new URL(url).searchParams.get("section")))).toEqual(new Set(["description", "comments", "files", "child_summaries"]));
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("reveals optional field rejection and marks a required priority without losing triage values", async () => {
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: true, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [{ key: "todo", name: "Todo", category: "todo" }], labels: [], properties: [],
      source_options: { projects: [], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "none", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  const base = backend(async requestId => json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "rejected", code: "invalid_request", mode: "accept_and_convert", preparation_id: prep,
    field_errors: [{ field: "acceptance_fields.start_date", code: "required" }] }, 400));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options") ? json(triageOptions) : base(url, init)));
  const user = userEvent.setup(); mount();
  const optional = (await screen.findByText("Dates and labels")).closest("details");
  expect(optional).not.toHaveAttribute("open");
  expect(screen.getByRole("combobox", { name: "Priority" })).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("combobox", { name: "Priority" })).toHaveAttribute("aria-required", "true");
  expect(screen.getByRole("combobox", { name: "Priority" })).toHaveAccessibleDescription("Choose a priority before dispatching.");
  await screen.findByText("Choose a priority before dispatching.");
  await user.click(screen.getByRole("combobox", { name: "Priority" }));
  await user.click(await screen.findByRole("option", { name: "High" }));
  expect(screen.getByRole("combobox", { name: "Priority" })).toHaveAttribute("aria-invalid", "false");
  await prepare(user); await waitFor(() => expect(screen.getByRole("checkbox")).toBeEnabled());
  expect(screen.getByRole("button", { name: "Confirm and dispatch" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Confirm and dispatch" }));
  await screen.findByText("Start date: A required or selected source value is unavailable.");
  await waitFor(() => expect(optional).toHaveAttribute("open"));
  expect(screen.getByRole("combobox", { name: "Priority" })).toHaveTextContent("High");
});

it.each([
  ["en", "Status", "Todo", "Backlog", "Priority", "Urgent", "Prepare shared materials", "Confirm and dispatch"],
  ["zh-Hans", "状态", "待办", "待规划", "优先级", "紧急", "准备共享资料", "确认并派发"],
] as const)("localizes acceptance choices in %s without changing custom status names or submitted keys", async (locale, statusLabel, todoLabel, backlogLabel, priorityLabel, urgentLabel, prepareLabel, dispatchLabel) => {
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [
      { key: "todo", name: "To Do", category: "todo" },
      { key: "backlog", name: "Backlog", category: "backlog" },
      { key: "ready_review", name: "Ready for review", category: "todo" },
    ], labels: [], properties: [], source_options: { projects: [], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "none", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  const base = backend(async requestId => json({ ...identity, request_id: requestId, operation_kind: "conversion_commit", outcome: "converted", code: "issue_converted", mode: "accept_and_convert", preparation_id: prep, event_id: prep, event_seq: "1", issue_revision: "2", collaboration_revision: "1" }));
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options") ? json(triageOptions) : base(url, init));
  vi.stubGlobal("fetch", fetcher); const user = userEvent.setup(); mount(locale);
  const status = await screen.findByRole("combobox", { name: statusLabel });
  expect(within(status).getByRole("option", { name: todoLabel })).toHaveValue("todo");
  expect(within(status).getByRole("option", { name: backlogLabel })).toHaveValue("backlog");
  expect(within(status).getByRole("option", { name: "Ready for review" })).toHaveValue("ready_review");
  await user.selectOptions(status, "ready_review");
  expect(status).toHaveValue("ready_review");
  await user.selectOptions(status, "backlog");
  await user.click(screen.getByRole("combobox", { name: priorityLabel }));
  await user.click(await screen.findByRole("option", { name: urgentLabel }));
  expect(screen.getByRole("combobox", { name: priorityLabel })).toHaveTextContent(urgentLabel);
  const prepareButton = screen.getByRole("button", { name: prepareLabel });
  await waitFor(() => expect(prepareButton).toBeEnabled()); await user.click(prepareButton);
  const confirm = await screen.findByRole("checkbox");
  await waitFor(() => expect(confirm).toBeEnabled()); await user.click(confirm);
  await user.click(screen.getByRole("button", { name: dispatchLabel }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url, init]) => url.endsWith("/collaboration-conversion") && init?.method === "POST")).toHaveLength(1));
  const commit = fetcher.mock.calls.find(([url, init]) => url.endsWith("/collaboration-conversion") && init?.method === "POST")!;
  expect(JSON.parse(String(commit[1]?.body)).acceptance_fields.status).toBe("backlog");
  expect(JSON.parse(String(commit[1]?.body)).acceptance_fields.priority).toBe("urgent");
});

it("supports keyboard priority choice and Escape without dismissing the dispatch dialog", async () => {
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [{ key: "todo", name: "Todo", category: "todo" }], labels: [], properties: [],
      source_options: { projects: [], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "none", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.endsWith("/options") ? json(triageOptions) : base(url, init)));
  const user = userEvent.setup(); mount();
  const priority = await screen.findByRole("combobox", { name: "Priority" });
  priority.focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("option", { name: "Urgent" });
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(priority).toHaveTextContent("Urgent"));
  await user.keyboard("{Enter}");
  await screen.findByRole("option", { name: "Urgent" });
  await user.keyboard("{ArrowDown}{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(priority).toHaveTextContent("Urgent");
  await waitFor(() => expect(priority).toHaveFocus());
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  await user.click(priority);
  await screen.findByRole("listbox");
  // The dialog may close while its retained child picker still owns a portal.
  await act(async () => { screen.getByRole("button", { name: "Close" }).click(); });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Reopen" }));
  expect(await screen.findByRole("combobox", { name: "Priority" })).toHaveTextContent("Urgent");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

it("disables the priority picker while preparation is pending and preserves its selection", async () => {
  const triageOptions = { ...options, admission_status: "pending", mode: "accept_and_convert", acceptance_context: {
    settings: { supported: true, enabled: true, acceptance_status: "todo", require_priority: false, responsibility_mode: "anyone", responsibility_member_id: null, revision: 1 },
    fields: { default_status: "todo", statuses: [{ key: "todo", name: "Todo", category: "todo" }], labels: [], properties: [],
      source_options: { projects: [], parents: [], parents_truncated: false, iterations: [], iterations_enabled: false } },
    defaults: { status: "todo", priority: "high", project_id: null, label_ids: [], start_date: null, due_date: null, current_iteration_id: null },
  } };
  let resolvePreparation!: () => void;
  const pendingPreparation = new Promise<void>(resolve => { resolvePreparation = resolve; });
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/options")) return json(triageOptions);
    if (url.endsWith("/preparations") && init?.method === "POST") await pendingPreparation;
    return base(url, init);
  }));
  const user = userEvent.setup(); mount();
  const priority = await screen.findByRole("combobox", { name: "Priority" });
  const prepareButton = screen.getByRole("button", { name: "Prepare shared materials" });
  await waitFor(() => expect(prepareButton).toBeEnabled());
  await user.click(priority);
  await screen.findByRole("listbox");
  // Begin the write without a pointer dismissal so the pending gate must close the portal.
  await act(async () => { prepareButton.click(); });
  expect(priority).toBeDisabled();
  await user.click(priority);
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  await act(async () => { resolvePreparation(); });
  await waitFor(() => expect(priority).toBeEnabled());
  expect(priority).toHaveTextContent("High");
});

it("explains collaboration_unavailable with reason and suggestion and allows rechecking into eligible state", async () => {
  let enabled = false;
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/options") && !enabled) {
      return json({
        ...options,
        eligible: false,
        blockers: ["collaboration_unavailable"],
        snapshot_token: null,
        snapshot_expires_at: null,
        material_totals: null,
      });
    }
    return base(url, init);
  }));
  const user = userEvent.setup();
  mount("zh-Hans");
  await screen.findByRole("heading", { name: "当前无法转为协作任务" });
  expect(screen.getByText("平台尚未开启协作任务创建功能。")).toBeInTheDocument();
  expect(screen.getByText(/请联系平台管理员在协作管理中开启创建开关后重试/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "准备共享资料" })).not.toBeInTheDocument();
  enabled = true;
  await user.click(screen.getByRole("button", { name: "重新核对" }));
  await screen.findByText("Whole original description");
  expect(screen.getByRole("button", { name: "准备共享资料" })).toBeInTheDocument();
});

it("renders context-specific details and suggestions for multiple blockers including done state and derived personal work", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({
    ...options,
    status: "done",
    status_category: "done",
    eligible: false,
    blockers: ["conversion_state_unsupported", "conversion_unavailable"],
    snapshot_token: null,
    snapshot_expires_at: null,
    material_totals: null,
  })));
  mount("zh-Hans");
  await screen.findByText("当前任务状态不支持转换。");
  expect(screen.getByText(/任务当前处于"已完成"状态/)).toBeInTheDocument();
  expect(screen.getByText(/请先将任务状态改为"待规划"、"待办"或"进行中"等未结束状态/)).toBeInTheDocument();
  expect(screen.getByText("当前任务不可转换。")).toBeInTheDocument();
  expect(screen.getByText(/该任务是由协作任务派生的个人开发任务/)).toBeInTheDocument();
  expect(screen.getByText(/请返回原协作任务中处理/)).toBeInTheDocument();
});

it("explains already-collaborative tasks with suggestion and opens transfer directly", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({
    ...options,
    eligible: false,
    blockers: ["issue_already_collaboration"],
    snapshot_token: null,
    snapshot_expires_at: null,
    material_totals: null,
  })));
  const user = userEvent.setup();
  const { navigate } = mount();
  await screen.findByText("This task is already a collaboration. Open it to transfer responsibility.");
  expect(screen.getByText(/No conversion is needed/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Open collaboration to transfer" }));
  expect(navigate).toHaveBeenCalled();
});

it("explains blocked preparation with attachment-specific recovery advice", async () => {
  const base = backend();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith(`/preparations/${prep}`)) {
      return json({
        ...prepared,
        state: "blocked",
        confirmed_snapshot_token: null,
        material_totals: { ...totals, files: 1 },
        blocked_files: 1,
        reason_code: "attachment_unavailable",
      });
    }
    return base(url, init);
  }));
  const user = userEvent.setup();
  mount();
  await screen.findByText("Whole original description");
  const prepareButton = screen.getByRole("button", { name: "Prepare shared materials" });
  await waitFor(() => expect(prepareButton).toBeEnabled());
  await user.click(prepareButton);
  await screen.findByText("Unable to load the complete materials. Retry before confirming.");
  expect(screen.getByText(/One or more required attachments could not be packaged for sharing/)).toBeInTheDocument();
});
