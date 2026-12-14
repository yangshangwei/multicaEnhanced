import { withHumanDeliveryContract } from "@multica/core/collaboration/test-fixtures";
import { expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { collaborationScope, newCollaborationDeliveryForm, saveCollaborationDeliveryRecord, preparePersonalWorkTransfer, parseCollaborationComment, parseCollaborationIssue, readCollaborationDrafts, type CollaborationComment, type CollaborationIssue } from "@multica/core/collaboration";
import { renderWithI18n } from "../test/i18n";
import { CollaborationWorkflow } from "./workflow";
import { CollaborationCommentList } from "./comment-list";
import { SourceCollaborationActionDialog } from "./source-bridge";
import { PopupVisibilityProvider } from "@multica/ui/components/ui/popup-visibility";
import { afterEach, beforeEach } from "vitest";
import { CollaborationMemoryPanel } from "./memory-panel";
import { parseCollaborationMemory } from "@multica/core/collaboration";

vi.mock("../rich-content", () => ({ RichContent: ({ content }: { content: string }) => <p>{content}</p> }));

const id = "00000000-0000-4000-8000-000000000001";
const recipientId = "00000000-0000-4000-8000-000000000002";
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "00000000-0000-4000-8000-000000000001" }, status: "authenticated" };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
vi.mock("@multica/core/realtime", () => ({ useCollaborationRealtime: vi.fn() }));
const client = new QueryClient();
beforeEach(() => { vi.spyOn(ApiClient.prototype, "getCollaborationMemory").mockResolvedValue(null); });
afterEach(() => { client.clear(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete (Element.prototype as { getAnimations?: unknown }).getAnimations; });
const account = { user_id: id, name: "Creator", avatar_url: "", external: true };
const caps = { reference: true, read: true, comment: true, control_ai: true, submit_command: true, invite: true, transfer: true, remove_participants: true, leave: false, edit: true, edit_source_structure: false, reorder: false, change_status: true, complete: true, cancel: true, reopen: false, resolve_thread: true, react: true };
const issue = parseCollaborationIssue({ human_delivery_version: 1, id, title: "Transfer me", description: "Body", status: "todo", status_category: "todo", priority: "none", source_workspace: { id, name: "Source", identifier: "SRC-1" }, creator: account, handler: account,
  collaboration_revision: "9007199254740993", lifecycle_epoch: "1", write_context: { participant_epoch: "2", account_epoch: "3" }, session: { id, queue_state: "paused", control_version: "1" }, capabilities: caps })!;

const submissionId = "00000000-0000-4000-8000-000000000009";
const submission = { id: submissionId, issue_id: id, event_seq: "8", lifecycle_epoch: "1", author_user_id: recipientId,
  author: { ...account, user_id: recipientId, name: "Result author" }, created_at: "2026-11-03T00:00:00Z", result: "Delivered outcome",
  basis: "Verified against the requested checks", attachment_ids: [], source_comment_id: null, evidence_state: "available" as const, decision: null };

const deliveryLayout = ({ workflow, deliveryActions }: { workflow: ReactNode; deliveryActions: ReactNode }) => <>
  {workflow}<section data-testid="current-delivery-actions">{deliveryActions}</section>
</>;

it.each(["en", "zh-Hans"] as const)("localizes workflow status choices in %s and submits the custom status key", async (locale) => {
  setApiInstance(new ApiClient("https://server.example"));
  const choices = [
    { key: "backlog", name: "Backlog", category: "backlog" },
    { key: "blocked", name: "Blocked", category: "blocked" },
    { key: "in_progress", name: "In Progress", category: "in_progress" },
    { key: "todo", name: "Todo", category: "todo" },
    { key: "client_check", name: "客户复核 / Client check", category: "in_progress" },
  ];
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "PATCH"
    ? { code: "status_changed", status: 200, collaboration_revision: "9007199254740994" }
    : { action: "change_status", status_options_version: "a".repeat(64), default_status: "todo", options: choices })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const source = { ...issue, creator: { ...account, user_id: recipientId }, capabilities: { ...issue.capabilities, complete: false } };
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>, { locale });
  const user = userEvent.setup();
  const start = locale === "zh-Hans" ? "开始处理" : "Start work";
  const statusLabel = locale === "zh-Hans" ? "状态" : "Status";
  const names = locale === "zh-Hans" ? ["待规划", "已阻塞", "进行中", "待办"] : ["Backlog", "Blocked", "In progress", "Todo"];
  await user.click(screen.getByRole("button", { name: start }));
  const form = screen.getByRole("form", { name: start });
  const picker = within(form).getByRole("combobox", { name: statusLabel });
  await waitFor(() => expect(picker).toHaveTextContent(names[2]!));
  await user.click(picker);
  for (const name of names) expect(await screen.findByRole("option", { name })).toBeVisible();
  if (locale === "zh-Hans") await user.keyboard("{End}{Enter}");
  else await user.click(await screen.findByRole("option", { name: choices[4]!.name }));
  expect(picker).toHaveTextContent(choices[4]!.name);
  await user.click(within(form).getByRole("button", { name: start }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1));
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ status: "client_check", status_options_version: "a".repeat(64) });
});

it("keeps an unavailable status localized and refuses submission until a valid choice is explicit", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "PATCH"
    ? { code: "status_changed", status: 200, collaboration_revision: "9007199254740994" }
    : { action: "change_status", status_options_version: "a".repeat(64), default_status: "todo", options: [
      { key: "todo", name: "Todo", category: "todo" }, { key: "in_progress", name: "In Progress", category: "in_progress" },
    ] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue} initialAction="change_status" initialStatus="blocked" /></QueryClientProvider>, { locale: "zh-Hans" });
  const form = screen.getByRole("form");
  const picker = within(form).getByRole("combobox", { name: "状态" });
  const confirm = within(form).getByRole("button", { name: "确认" });
  await waitFor(() => expect(picker).toHaveAttribute("aria-invalid", "true"));
  expect(picker).toHaveTextContent("已阻塞");
  expect(confirm).toBeDisabled();
  fireEvent.submit(form);
  expect(fetcher.mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);
  const user = userEvent.setup();
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "进行中" }));
  expect(picker).not.toHaveAttribute("aria-invalid", "true");
  await user.click(confirm);
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1));
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ status: "in_progress" });
});

it("preserves a board drop's selected status while its status options arrive asynchronously", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  let resolveOptions!: (response: Response) => void;
  const pendingOptions = new Promise<Response>((resolve) => { resolveOptions = resolve; });
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "PATCH"
    ? new Response(JSON.stringify({ code: "status_changed", status: 200, collaboration_revision: "9007199254740994" }))
    : pendingOptions);
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue}
    embedded initialAction="change_status" initialStatus="in_progress" /></QueryClientProvider>);
  const form = screen.getByRole("form", { name: "Change status" });
  const picker = within(form).getByRole("combobox", { name: "Status" });
  const confirm = within(form).getByRole("button", { name: "Confirm" });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(picker).toHaveTextContent("In progress");
  expect(picker).toBeDisabled();
  expect(confirm).toBeDisabled();

  await act(async () => resolveOptions(new Response(JSON.stringify({ action: "change_status", status_options_version: "a".repeat(64),
    default_status: "backlog", options: [
      { key: "backlog", name: "Backlog", category: "backlog" },
      { key: "in_progress", name: "In Progress", category: "in_progress" },
      { key: "todo", name: "Todo", category: "todo" },
    ] }))));
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(picker).toHaveTextContent("In progress");
  expect(picker).not.toHaveTextContent("Backlog");
  expect(fetcher.mock.calls.every(([, init]) => init?.method !== "PATCH")).toBe(true);

  await userEvent.setup().click(confirm);
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1));
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ status: "in_progress", status_options_version: "a".repeat(64) });
});

it("opens comment preparation in a named modal without scrolling, preserves focus through refetch, and returns to its opener", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false } };
  const comment = parseCollaborationComment({ id: recipientId, issue_id: id, author_type: "member", author: account, content: "Prepared result", type: "comment", parent_id: null,
    comment_revision: "1", attachment_ids: [], created_at: "2026-11-03T00:00:00Z", updated_at: "2026-11-03T00:00:00Z", deleted_at: null, resolved_at: null, resolved_by: null,
    can_edit: true, can_resolve: true, reactions: [] })!;
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  function Journey({ revision }: { revision: string }) {
    const [prepared, setPrepared] = useState<CollaborationComment | null>(null);
    return <QueryClientProvider client={client}><section data-tab-scroll-root="account-detail">
      <details><summary>Workflow</summary><details><summary>Actions</summary>
        <CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...source, collaboration_revision: revision }} resultFromComment={prepared} onResultPrepared={() => setPrepared(null)} />
      </details></details>
      <button onClick={() => setPrepared(comment)}>Use in result</button>
      <button onClick={() => setPrepared({ ...comment, content: "Another result" })}>Use updated comment</button>
    </section></QueryClientProvider>;
  }
  const { rerender } = renderWithI18n(<Journey revision={issue.collaboration_revision} />);
  const user = userEvent.setup();
  const opener = screen.getByRole("button", { name: "Use in result" });
  await user.click(opener);
  const form = await screen.findByRole("form", { name: "Record result and complete" });
  const heading = within(form).getByRole("heading", { name: "Record result and complete" });
  expect(heading).toHaveFocus();
  for (const disclosure of document.querySelectorAll("details")) {
    if (disclosure.contains(form)) expect(disclosure.open).toBe(true);
  }
  expect(screen.getByRole("dialog", { name: "Record result and complete" })).toContainElement(form);
  expect(scroll).not.toHaveBeenCalled();
  const note = within(form).getByLabelText("Completion note");
  expect(note).toHaveValue("Prepared result");
  expect(within(form).queryByLabelText("Basis")).toBeNull();
  await waitFor(() => expect(within(form).getByRole("button", { name: "Complete task" })).toBeEnabled());
  scroll.mockClear();
  await user.type(note, " with further checks");
  rerender(<Journey revision="9007199254740994" />);
  expect(note).toHaveFocus();
  expect(scroll).not.toHaveBeenCalled();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(opener).toHaveFocus());
  const nextOpener = screen.getByRole("button", { name: "Use updated comment" });
  await user.click(nextOpener);
  const nextForm = screen.getByRole("form", { name: "Record result and complete" });
  expect(within(nextForm).getByRole("heading")).toHaveFocus();
  expect(within(nextForm).getByLabelText("Completion note")).toHaveValue("Another result");
  await user.click(within(nextForm).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(nextOpener).toHaveFocus());
  expect(scroll).not.toHaveBeenCalled();
  expect(fetch.mock.calls.every(([, init]) => !init || init.method !== "POST")).toBe(true);
});

it("returns a lost comment-prepared submission to its live comment-menu opener through the real popup exit", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  // Match Chromium's exit lifetime and focusout on focused DOM removal.
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value(this: Element) {
    return this.matches('[data-closed][data-slot="dialog-content"], [data-closed][data-slot="dropdown-menu-content"]')
      ? [{ finished: new Promise<void>(resolve => setTimeout(resolve, 60)) }] : [];
  } });
  const removeChild = Node.prototype.removeChild;
  vi.spyOn(Node.prototype, "removeChild").mockImplementation(function(this: Node, child: Node) {
    const active = document.activeElement;
    if (active && active !== document.body && child.contains(active)) active.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    return removeChild.call(this, child);
  } as typeof removeChild);
  const source: CollaborationIssue = { ...issue, creator: submission.author, status: "in_progress", status_category: "in_progress",
    delivery: { current: null, latest: null, has_history: false }, capabilities: { ...issue.capabilities, submit_acceptance: true, complete: false } };
  const comment = parseCollaborationComment({ id: recipientId, issue_id: id, author_type: "member", author: account, content: "Prepared result", type: "comment", parent_id: null,
    comment_revision: "1", attachment_ids: [], created_at: "2026-11-03T00:00:00Z", updated_at: "2026-11-03T00:00:00Z", deleted_at: null, resolved_at: null, resolved_by: null,
    can_edit: true, can_resolve: true, reactions: [] })!;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("status-options")) return new Response(JSON.stringify({ action: "submit_acceptance", status_options_version: "a".repeat(64), default_status: "in_review", options: [{ key: "in_review", name: "In review", category: "in_review" }] }));
    if (init?.method === "POST") throw new TypeError("Response lost");
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  function Journey({ current }: { current: CollaborationIssue }) {
    const [prepared, setPrepared] = useState<CollaborationComment | null>(null);
    return <QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={current} resultFromComment={prepared} onResultPrepared={() => setPrepared(null)}
      renderLayout={({ workflow, deliveryActions }) => <>{workflow}<section>{deliveryActions}</section><CollaborationCommentList scope={collaborationScope(id)} issue={current} comments={[comment]} onReply={() => {}}
        onPrepareResult={current.delivery?.current ? undefined : setPrepared} /></>} /></QueryClientProvider>;
  }
  const mounted = renderWithI18n(<Journey current={source} />);
  const opener = screen.getByRole("button", { name: "Comment actions" });
  await userEvent.click(opener);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Use in result" }));
  const form = await screen.findByRole("form", { name: "Submit result" });
  await userEvent.type(within(form).getByLabelText("Basis"), "Checked original evidence");
  await userEvent.click(within(form).getByRole("button", { name: "Submit result" }));
  await screen.findByRole("button", { name: "Check original result" });
  // Realtime sees the commit although the POST response remains unknown.
  mounted.rerender(<Journey current={{ ...source, status: "in_review", status_category: "in_review", handler: source.creator,
    delivery: { current: submission, latest: submission, has_history: true } }} />);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Check original result" })).toBeVisible();
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  expect(opener).toBeEnabled();
  await waitFor(() => expect(opener).toHaveFocus());
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

// Server/Core own the permission, identity and lifecycle matrices. These tests
// verify the human forms send their explicit result and selected decision.
it("requires a result and basis for text-only delivery and preserves the input across dismissal", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, creator: submission.author, status: "in_progress", status_category: "in_progress" as const,
    ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false },
    capabilities: { ...issue.capabilities, submit_acceptance: true, complete: false, return_acceptance: false, change_ai_policy: false } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockImplementation(async (url) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "submit_acceptance", status_options_version: "a".repeat(64), default_status: "in_review", options: [{ key: "in_review", name: "In review", category: "in_review" }] }
    : { code: "acceptance_submitted", status: 200, collaboration_revision: "9007199254740994", delivery_confirmation: { submission_id: submissionId, attachment_ids: [] } })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} discussion={{ count: 2, coverage: "partial", onView: vi.fn() }} /></QueryClientProvider>);
  expect(screen.getByText("2 unresolved threads in loaded comments")).toBeVisible();
  const user = userEvent.setup();
  const opener = screen.getByRole("button", { name: /Submit (result|for acceptance)/ });
  await user.click(opener);
  expect(screen.getByRole("heading", { name: "Submit result" })).toHaveFocus();
  await user.type(await screen.findByLabelText("Result"), "A text-only result");
  const form = screen.getByRole("form", { name: "Submit result" });
  expect(within(form).getByRole("button", { name: "Submit result" })).toBeDisabled();
  await user.type(screen.getByLabelText("Basis"), "Checked the requested behavior");
  await user.click(within(form).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(opener).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Submit result" }));
  expect(screen.getByLabelText("Result")).toHaveValue("A text-only result");
  expect(screen.getByLabelText("Basis")).toHaveValue("Checked the requested behavior");
  await user.click(within(screen.getByRole("form", { name: "Submit result" })).getByRole("button", { name: "Submit result" }));
  expect(await screen.findByText("Action confirmed.")).toBeInTheDocument();
  const write = fetch.mock.calls.find(([url]) => new URL(url).pathname.endsWith("acceptance-submissions"));
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ note: "A text-only result", basis: "Checked the requested behavior", attachment_ids: [] });
});

it("accepts the exact observed submission and shows its author before completion", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const, ai_policy: "manual" as const,
    delivery: { current: submission, latest: submission, has_history: true }, capabilities: { ...issue.capabilities, return_acceptance: true, change_ai_policy: true } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockImplementation(async (url) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] }
    : { code: "completed", status: 200, collaboration_revision: "9007199254740994", delivery_confirmation: { submission_id: submissionId, attachment_ids: [] } })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} renderLayout={deliveryLayout} /></QueryClientProvider>);
  expect(within(screen.getByTestId("current-delivery-actions")).getByRole("button", { name: "Accept and complete" })).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Accept and complete" })).toHaveLength(1);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Accept and complete|^Complete$/ }));
  const firstForm = await screen.findByRole("form", { name: "Accept and complete" });
  await user.click(within(firstForm).getByRole("button", { name: "Close" }));
  const opener = within(screen.getByTestId("current-delivery-actions")).getByRole("button", { name: "Accept and complete" });
  await waitFor(() => expect(opener).toHaveFocus());
  await user.click(opener);
  const form = await screen.findByRole("form", { name: "Accept and complete" });
  expect(within(form).getByText("Result author")).toBeInTheDocument();
  expect(within(form).getByText("Delivered outcome")).toBeInTheDocument();
  expect(within(form).queryByLabelText("Result")).not.toBeInTheDocument();
  await user.click(within(form).getByRole("button", { name: "Accept and complete" }));
  expect(await screen.findByText("Action confirmed.")).toBeInTheDocument();
  const write = fetch.mock.calls.find(([url]) => new URL(url).pathname.endsWith("lifecycle"));
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ action: "complete", submission_id: submissionId });
});

it("shows waiting guidance beside a pending result without granting acceptance to a different participant", () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const,
    delivery: { current: submission, latest: submission, has_history: true } };
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(recipientId)} issue={source} renderLayout={deliveryLayout} onDiscuss={() => {}} /></QueryClientProvider>);
  const footer = screen.getByTestId("current-delivery-actions");
  expect(within(footer).getByText(/Creator/)).toBeVisible();
  expect(within(footer).getByRole("button", { name: "Comments" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Accept and complete" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Record result and complete" })).not.toBeInTheDocument();
});

it("returns the exact result with a reason and defaults to its actual author", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const, ai_policy: "manual" as const,
    delivery: { current: submission, latest: submission, has_history: true }, capabilities: { ...issue.capabilities, return_acceptance: true, change_ai_policy: true } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockImplementation(async (url) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "return_acceptance", status_options_version: "a".repeat(64), default_status: "in_progress", options: [{ key: "in_progress", name: "In progress", category: "in_progress" }] }
    : { code: "acceptance_returned", status: 200, collaboration_revision: "9007199254740994" })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Return for revision" }));
  const form = await screen.findByRole("form", { name: "Return for revision" });
  expect(within(form).getByText("Selected account: Result author")).toBeInTheDocument();
  expect(within(form).getByRole("button", { name: "Return for revision" })).toBeDisabled();
  await user.type(within(form).getByLabelText("Revision reason"), "Cover the missing case");
  await user.click(within(form).getByRole("button", { name: "Return for revision" }));
  expect(await screen.findByText("Action confirmed.")).toBeInTheDocument();
  const write = fetch.mock.calls.find(([url]) => new URL(url).pathname.endsWith("acceptance-returns"));
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ submission_id: submissionId, target_user_id: recipientId, note: "Cover the missing case" });
});

it("retries failed status candidates in the same dialog while preserving the reason and blocking pending submission", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const, ai_policy: "manual" as const,
    delivery: { current: submission, latest: submission, has_history: true }, capabilities: { ...issue.capabilities, return_acceptance: true } };
  let finishRetry!: (response: Response) => void;
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Temporarily unavailable" }), { status: 503 }))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishRetry = resolve; }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Return for revision" }));
  const dialog = screen.getByRole("dialog", { name: "Return for revision" });
  const form = within(dialog).getByRole("form", { name: "Return for revision" });
  expect(await within(form).findByRole("alert")).toHaveTextContent("Could not load collaboration. Try again.");
  const reason = within(form).getByRole("textbox", { name: "Revision reason" });
  await user.type(reason, "Cover the missing case without losing this reason");
  const confirm = within(form).getByRole("button", { name: "Return for revision" });
  expect(confirm).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(1);

  await user.click(within(form).getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(within(form).getByText("Loading collaboration...")).toHaveAttribute("role", "status");
  expect(within(form).getByRole("combobox", { name: "Status after this action" })).toBeDisabled();
  expect(screen.getByRole("dialog", { name: "Return for revision" })).toBe(dialog);
  expect(within(dialog).getByRole("form", { name: "Return for revision" })).toBe(form);
  expect(within(form).getByRole("textbox", { name: "Revision reason" })).toBe(reason);
  expect(reason).toHaveValue("Cover the missing case without losing this reason");
  expect(confirm).toBeDisabled();
  fireEvent.submit(form);
  expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);

  await act(async () => finishRetry(new Response(JSON.stringify({ action: "return_acceptance", status_options_version: "b".repeat(64),
    default_status: "in_progress", options: [{ key: "in_progress", name: "In progress", category: "in_progress" }] }))));
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(within(form).getByRole("combobox", { name: "Status after this action" })).toHaveTextContent("In progress");
  expect(within(form).queryByText("Loading collaboration...")).not.toBeInTheDocument();
  expect(within(form).queryByRole("alert")).not.toBeInTheDocument();
  expect(within(form).getByRole("textbox", { name: "Revision reason" })).toBe(reason);
  expect(reason).toHaveValue("Cover the missing case without losing this reason");
  expect(fetch.mock.calls.every(([url, init]) => new URL(url).pathname.endsWith("status-options") && init?.method !== "POST")).toBe(true);
  expect(readCollaborationDrafts({ ...collaborationScope(id), issueId: id })).toEqual([]);
});

it("explains an oversized revision reason, preserves it, and clears the error after correction", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const, ai_policy: "manual" as const,
    delivery: { current: submission, latest: submission, has_history: true }, capabilities: { ...issue.capabilities, return_acceptance: true } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ action: "return_acceptance", status_options_version: "a".repeat(64), default_status: "in_progress", options: [{ key: "in_progress", name: "In progress", category: "in_progress" }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Return for revision" }));
  const form = screen.getByRole("form", { name: "Return for revision" });
  const reason = within(form).getByLabelText("Revision reason");
  const tooLong = "界".repeat(21846);
  fireEvent.change(reason, { target: { value: tooLong } });
  expect(reason).toHaveValue(tooLong);
  expect(reason).toHaveAttribute("aria-invalid", "true");
  expect(reason).toHaveAccessibleDescription(/65536-byte limit/);
  expect(within(form).getByRole("alert")).toHaveTextContent(/Shorten it/);
  expect(within(form).getByRole("button", { name: "Return for revision" })).toBeDisabled();
  fireEvent.submit(form);
  expect(fetch.mock.calls.every(([, init]) => !init || init.method !== "POST")).toBe(true);
  fireEvent.change(reason, { target: { value: "Cover the missing case" } });
  expect(reason).not.toHaveAttribute("aria-invalid");
  expect(reason).not.toHaveAttribute("aria-describedby");
  expect(within(form).queryByRole("alert")).toBeNull();
  await waitFor(() => expect(within(form).getByRole("button", { name: "Return for revision" })).toBeEnabled());
});

it("retains the basis of a legacy draft and reports individual field byte limits", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const scope = { server: collaborationScope(id).server, userId: id, context: { kind: "issue" as const, issueId: issue.id, sourceWorkspaceId: issue.source_workspace.id } };
  saveCollaborationDeliveryRecord({ ...newCollaborationDeliveryForm(scope, "result"), content: "Old note", basis: "Old basis" });
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Record result and complete" }));
  const form = screen.getByRole("form", { name: "Record result and complete" });
  const result = within(form).getByLabelText("Completion note");
  const basis = within(form).getByLabelText("Basis");
  const tooLong = "😀".repeat(16385);
  fireEvent.change(result, { target: { value: tooLong } });
  fireEvent.change(basis, { target: { value: "Checked the requested result" } });
  expect(result).toHaveValue(tooLong);
  expect(result).toHaveAttribute("aria-invalid", "true");
  expect(result).toHaveAccessibleDescription(/64 KiB/);
  expect(basis).not.toHaveAttribute("aria-invalid");
  expect(basis).not.toHaveAccessibleDescription(/64 KiB/);
  expect(within(form).getByRole("button", { name: "Complete task" })).toBeDisabled();
  fireEvent.change(result, { target: { value: "Finished the requested work" } });
  fireEvent.change(basis, { target: { value: tooLong } });
  expect(basis).toHaveValue(tooLong);
  expect(basis).toHaveAttribute("aria-invalid", "true");
  expect(basis).toHaveAccessibleDescription(/64 KiB/);
  expect(result).not.toHaveAttribute("aria-invalid");
  expect(result).not.toHaveAccessibleDescription(/64 KiB/);
  fireEvent.submit(form);
  expect(fetch.mock.calls.every(([, init]) => !init || init.method !== "POST")).toBe(true);
  fireEvent.change(basis, { target: { value: "Checked the requested result" } });
  expect(basis).not.toHaveAttribute("aria-invalid");
  expect(within(form).queryByRole("alert")).toBeNull();
  await waitFor(() => expect(within(form).getByRole("button", { name: "Complete task" })).toBeEnabled());
});

it("records a self-handled result and completes without a transfer form", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false } };
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockImplementation(async (url) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] }
    : { code: "completed", status: 200, collaboration_revision: "9007199254740994", delivery_confirmation: { submission_id: submissionId, attachment_ids: [] } })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Record result and complete" }));
  const form = await screen.findByRole("form", { name: "Record result and complete" });
  expect(within(form).queryByRole("button", { name: "Recipient" })).not.toBeInTheDocument();
  expect(within(form).queryByRole("textbox", { name: "Basis" })).toBeNull();
  const finish = within(form).getByRole("button", { name: "Complete task" });
  const note = within(form).getByLabelText("Completion note");
  await waitFor(() => expect(finish).toBeEnabled());
  expect(within(form).queryByRole("combobox")).toBeNull();
  expect(within(form).queryByText("Project acceptance requirements")).toBeNull();
  const attachments = within(form).getByText("Add attachments (optional)");
  expect(attachments.closest("details")).not.toHaveAttribute("open");
  await user.click(attachments);
  expect(within(form).getByRole("button", { name: "Upload from computer" })).toBeVisible();
  expect(within(form).getByText("Choose shared files")).toBeVisible();
  await user.click(attachments);
  await user.click(finish);
  expect(note).toHaveFocus();
  expect(note).toHaveAccessibleDescription("Enter a completion note.");
  expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  await user.type(note, "Finished my own work");
  expect(within(form).queryByText("Enter a completion note.")).toBeNull();
  await user.click(finish);
  expect(await screen.findByText("Action confirmed.")).toBeInTheDocument();
  const write = fetch.mock.calls.find(([url]) => new URL(url).pathname.endsWith("lifecycle"));
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ action: "complete", note: "Finished my own work", attachment_ids: [] });
  expect(JSON.parse(String(write?.[1]?.body))).not.toHaveProperty("basis");
  expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith("handoffs"))).toBe(false);
});

it("restores shared files and records the selected completion status and legacy basis", async () => {
  const api = new ApiClient("https://server.example");
  setApiInstance(api);
  const source = { ...issue, ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false } };
  const scope = collaborationScope(id);
  const draft = newCollaborationDeliveryForm({ ...scope, context: { kind: "issue", issueId: id, sourceWorkspaceId: id } }, "result");
  saveCollaborationDeliveryRecord({ ...draft, content: "Finished", basis: "Checked", selectedAttachmentIds: [recipientId] });
  vi.spyOn(api, "getCollaborationDraftAttachments").mockResolvedValue({ draft_id: draft.draftId, attachments: [] });
  vi.spyOn(api, "getCollaborationAttachments").mockResolvedValue({ issue_id: id, attachments: [{
    id: recipientId, draft_id: recipientId, issue_id: id, intended_issue_id: id, source_workspace_id: id, uploader_user_id: id,
    name: "Shared report.txt", content_type: "text/plain", size_bytes: 5, version: "1", created_at: submission.created_at, delivered_at: submission.created_at,
  }] });
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [
      { key: "done", name: "Done", category: "done" }, { key: "verified", name: "Verified", category: "done" }] }
    : { code: "completed", collaboration_revision: "9007199254740994", delivery_confirmation: { submission_id: submissionId, attachment_ids: [recipientId] } })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={source} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Record result and complete" }));
  const form = within(screen.getByRole("form", { name: "Record result and complete" }));
  const attachment = await form.findByRole("checkbox", { name: "Shared report.txt" });
  expect(attachment).toBeVisible();
  expect(attachment).toBeChecked();
  await user.click(form.getByRole("combobox", { name: "Status after this action" }));
  await user.click(await screen.findByRole("option", { name: "Verified" }));
  await user.click(form.getByRole("button", { name: "Complete task" }));
  expect(await screen.findByText("Action confirmed.")).toBeVisible();
  const write = fetcher.mock.calls.find(([url]) => new URL(url).pathname.endsWith("lifecycle"));
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ status: "verified", note: "Finished", basis: "Checked", attachment_ids: [recipientId] });
});

it.each(["en", "zh-Hans"] as const)("opens Participants lazily by keyboard and describes a source member's discussion access in %s", async (locale) => {
  setApiInstance(new ApiClient("https://server.example"));
  const participant = { ...account, user_id: recipientId, name: "Current participant", account_active: true };
  const source = { ...issue, creator: participant, handler: participant, write_context: null,
    capabilities: { ...issue.capabilities, comment: true, edit: false, complete: false } };
  const fetch = vi.fn(async (url: string) => {
    if (new URL(url).pathname.endsWith("/participants")) return new Response(JSON.stringify({
      protocol_version: 1, issue_id: id, collaboration_revision: source.collaboration_revision, participants: [participant],
    }));
    throw new Error("Unexpected participant context request");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>, { locale });
  const title = locale === "zh-Hans" ? "参与者" : "Participants";
  const permissionLabel = locale === "zh-Hans" ? "我的主要权限" : "My key permissions";
  expect(screen.queryByLabelText(permissionLabel)).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
  const trigger = screen.getByRole("button", { name: title });
  trigger.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(screen.getByRole("button", { name: permissionLabel }));
  const permissions = screen.getByRole("region", { name: permissionLabel });
  expect(permissions).toHaveTextContent(locale === "zh-Hans" ? "查看 · 参与讨论" : "Read · Discuss");
  expect(screen.queryByText(locale === "zh-Hans" ? /查看者|你的角色/ : /Reader|Your role/)).not.toBeInTheDocument();
  expect(permissions).not.toHaveTextContent(locale === "zh-Hans" ? "验收并完成" : "Accept and complete");
  expect(permissions).not.toHaveTextContent(locale === "zh-Hans" ? "编辑任务" : "Edit issue");

  const list = await screen.findByRole("list", { name: title });
  expect(await within(list).findByText("Current participant")).toBeInTheDocument();
  expect(within(list).getByText(locale === "zh-Hans" ? "发起人" : "Creator")).toBeInTheDocument();
  expect(within(list).getByText(locale === "zh-Hans" ? "当前处理人" : "Current handler")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: locale === "zh-Hans" ? "移除 Current participant" : "Remove Current participant" })).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

async function chooseExactRecipient(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.click(screen.getByRole("button", { name: "Recipient" }));
  await user.type(screen.getByPlaceholderText("Search recipients"), "recipient");
  await user.click(await screen.findByRole("button", { name: "Find by full username, email, or account ID" }));
  await user.type(screen.getByLabelText("Find by full username, email, or account ID"), value);
  await user.click(screen.getByRole("button", { name: "Find account" }));
  await user.click(await screen.findByRole("button", { name: "Use this account" }));
}

it("resolves one exact recipient, preserves an unknown transfer, and recovers its original receipt", async () => {
  const api = new ApiClient("https://server.example"); setApiInstance(api);
  let saved = parseCollaborationMemory({ issue_id: id, version: "1", content: "Original notes", bytes: 14, max_bytes: 131072,
    author: { kind: "member", member: account }, created_at: "2026-12-07T00:00:00Z", restored_from_version: null, can_edit: true, can_purge: false })!;
  vi.mocked(api.getCollaborationMemory).mockImplementation(async () => saved);
  const save = vi.spyOn(api, "updateCollaborationMemory").mockImplementation(async (_id, requestId, input) => {
    saved = { ...saved, version: "2", content: input.content, bytes: new TextEncoder().encode(input.content).length };
    return { protocol_version: 1, request_id: requestId, action: "memory_update", issue_id: id, version: "2", current_version: "2",
      code: "memory_updated", status: 200, max_bytes: 131072, bytes: saved.bytes, event_seq: "2" };
  });
  const scope = collaborationScope(id);
  const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async (input) => {
    if (input.includes("/recipients/search")) return new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, scope: "directory", source_member: true, recent: [], recipients: [], next_cursor: null }));
    if (input.includes("/recipients/resolve")) return new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, recipient: { ...account, user_id: recipientId, name: "New handler" } }));
    if (input.endsWith("/handoffs")) throw new TypeError("Connection lost");
    if (input.includes("/operations/")) return new Response(JSON.stringify({ code: "transferred", collaboration_revision: "9007199254740994", status: 200 }));
    throw new Error(`Unexpected request ${input}`);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationMemoryPanel scope={scope} issue={issue} /><CollaborationWorkflow scope={scope} issue={issue} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Edit handoff notes" }));
  await user.clear(screen.getByRole("textbox", { name: "Handoff notes (Markdown)" }));
  await user.type(screen.getByRole("textbox", { name: "Handoff notes (Markdown)" }), "Saved next steps");
  await user.click(screen.getByRole("button", { name: "Save handoff notes" }));
  await screen.findByText("Handoff notes saved as v2.");
  await user.click(screen.getByRole("button", { name: "Transfer" }));
  const savedNotes = screen.getByRole("region", { name: "Saved handoff notes" });
  expect(await within(savedNotes).findByText("Saved next steps")).toBeVisible();
  expect(savedNotes).toHaveTextContent("v2");
  await user.click(within(savedNotes).getByRole("button", { name: "View handoff notes" }));
  expect(within(savedNotes).getByText("Saved next steps")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await chooseExactRecipient(user, "new-handler");
  expect(await screen.findByText("Selected account: New handler")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Note"), "Keep original note");
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText(/The result is not confirmed/)).toBeInTheDocument();
  expect(save).toHaveBeenCalledOnce();
  expect(saved.version).toBe("2");
  expect(savedNotes).toHaveTextContent("Saved next steps");
  const [draft] = readCollaborationDrafts({ ...scope, issueId: id });
  expect(draft?.payload).toMatchObject({ targetUserId: recipientId, note: "Keep original note", expectedCollaborationRevision: "9007199254740993" });
  const dialog = screen.getByRole("dialog", { name: "Transfer" });
  await user.click(within(dialog).getByRole("button", { name: "Check original result" }));
  await waitFor(() => expect(readCollaborationDrafts({ ...scope, issueId: id })).toEqual([]));
  const recoveryCall = fetch.mock.calls.find(([input]) => input.includes(`/operations/${draft!.requestId}`));
  expect(recoveryCall?.[0]).toContain(`/operations/${draft!.requestId}`);
  expect(recoveryCall?.[1]?.method ?? "GET").toBe("GET");
  expect(screen.getByText("Action confirmed.")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.filter(([input]) => input.endsWith("/handoffs"))).toHaveLength(1);
});

it("discards an in-flight exact lookup after the recipient text changes", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockImplementation((input: string) => input.includes("/recipients/search")
    ? Promise.resolve(new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, scope: "directory", source_member: true, recent: [], recipients: [], next_cursor: null })))
    : new Promise<Response>((resolve) => { finish = resolve; }))));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={issue} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Transfer" }));
  await user.click(screen.getByRole("button", { name: "Recipient" }));
  await user.type(screen.getByPlaceholderText("Search recipients"), "recipient");
  await user.click(await screen.findByRole("button", { name: "Find by full username, email, or account ID" }));
  const exact = screen.getByLabelText("Find by full username, email, or account ID");
  await user.type(exact, "previous-account");
  await user.click(screen.getByRole("button", { name: "Find account" }));
  await user.clear(exact);
  await user.type(exact, "new-account");
  await act(async () => finish(new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, recipient: { ...account, user_id: recipientId, name: "Previous account" } }))));
  expect(screen.queryByText("Selected account: Previous account")).toBeNull();
  expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
});

// The receipt/error and access-epoch matrices live in core/collaboration/operation.test.ts.
it("shows a real stale-revision refusal immediately and keeps input for an explicit new submit", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  const editable = { ...issue, start_date: null, due_date: null };
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "stale_revision", code: "stale_revision", collaboration_revision: "9007199254740994" }), { status: 409 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ code: "issue_edited", collaboration_revision: "9007199254740995" })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const ui = (value: typeof editable) => <QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={value} /></QueryClientProvider>;
  const { rerender } = renderWithI18n(ui(editable));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit issue" }));
  await user.clear(screen.getByLabelText("Title"));
  await user.type(screen.getByLabelText("Title"), "My retained title");
  rerender(ui({ ...editable, title: "Someone else's title", description: "New remote body", collaboration_revision: "9007199254740994" }));
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body)).toMatchObject({ title: "My retained title", expected_collaboration_revision: "9007199254740993" });
  expect(screen.getByLabelText("Title")).toHaveValue("My retained title");
  expect(await screen.findByText(/The server did not apply this action/)).toBeInTheDocument();
  expect(screen.queryByText("Could not load collaboration. Try again.")).toBeNull();
  expect(screen.queryByText(/The result is not confirmed/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check original result" })).toBeNull();
  expect(readCollaborationDrafts({ ...scope, issueId: id })).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Keep input and use current version" }));
  expect(screen.getByLabelText("Title")).toHaveValue("My retained title");
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText("Action confirmed.")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1]?.[1]?.body)).toMatchObject({ title: "My retained title", expected_collaboration_revision: "9007199254740994" });
  expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("Idempotency-Key")).not.toBe(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Idempotency-Key"));
});

it.each(["en", "zh-Hans"] as const)("explains removal truthfully in %s and submits only after confirmation with the captured revision", async (locale) => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  const participant = { ...account, user_id: recipientId, name: "Current developer", account_active: false };
  const fetch = vi.fn().mockImplementation(async (url: string) => url.endsWith("/participants")
    ? new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [{ ...account, account_active: true }, participant] }))
    : new Response(JSON.stringify({ status: 409, code: "stale_revision", collaboration_revision: "9007199254740994" }), { status: 409 }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const original = { ...issue, handler: participant };
  const ui = (value: typeof original) => <QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={value} /></QueryClientProvider>;
  const { rerender } = renderWithI18n(ui(original), { locale });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: locale === "zh-Hans" ? "参与者" : "Participants" }));
  expect(await screen.findByText(locale === "zh-Hans" ? "账号不可用" : "Account unavailable")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: locale === "zh-Hans" ? "Current developer的人员操作" : "Actions for Current developer" }));
  await user.click(await screen.findByRole("menuitem", { name: locale === "zh-Hans" ? "移除 Current developer" : "Remove Current developer" }));
  const confirmation = await screen.findByRole("alertdialog", { name: locale === "zh-Hans" ? "移除 Current developer？" : "Remove Current developer?" });
  expect(confirmation).toHaveTextContent(locale === "zh-Hans" ? "撤销其参与关系" : "Their participation in this collaboration will be revoked");
  expect(confirmation).toHaveTextContent(locale === "zh-Hans" ? "仍可能通过来源工作空间的独立授权查看任务、参与讨论" : "may still be able to read and discuss the issue through independent source-workspace permissions");
  expect(confirmation).toHaveTextContent(locale === "zh-Hans" ? "处理责任将同时交回发起人" : "Handling will return to the creator");
  expect(confirmation).not.toHaveTextContent(locale === "zh-Hans" ? /资源授权|指令|停止/ : /resource authorizations|waiting inputs|asked to stop/);
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  rerender(ui({ ...original, collaboration_revision: "9007199254740994" }));
  await user.click(screen.getByRole("button", { name: locale === "zh-Hans" ? "移除参与者" : "Remove participant" }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith(`/participants/${recipientId}/remove`))).toBe(true));
  const call = fetch.mock.calls.find(([url]) => url.endsWith(`/participants/${recipientId}/remove`));
  expect(JSON.parse(call?.[1]?.body)).toMatchObject({ expected_collaboration_revision: "9007199254740993" });
  expect(await screen.findByText(locale === "zh-Hans" ? /服务器未执行此操作/ : /The server did not apply this action/)).toBeInTheDocument();
});

it("keeps a failed removal confirmation and recovers only its original request", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  const participant = { ...account, user_id: recipientId, name: "Other participant", account_active: true };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/remove") && init?.method === "POST") throw new TypeError("Response lost");
    if (url.includes("/operations/")) return new Response(JSON.stringify({ code: "participant_removed", status: 200, collaboration_revision: "9007199254740994" }));
    return new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [participant] }));
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={issue} /></QueryClientProvider>);
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Participants" });
  await user.click(trigger);
  await user.click(await screen.findByRole("button", { name: "Actions for Other participant" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove Other participant" }));
  await screen.findByRole("alertdialog", { name: "Remove Other participant?" });
  await user.click(screen.getByRole("button", { name: "Remove participant" }));
  const confirmation = await screen.findByRole("alertdialog", { name: "Remove Other participant?" });
  expect(await within(confirmation).findByRole("button", { name: "Check original result" })).toBeEnabled();
  expect(within(confirmation).getByRole("button", { name: "Remove participant" })).toBeDisabled();
  const [draft] = readCollaborationDrafts({ ...scope, issueId: id });
  expect(draft?.payload).toMatchObject({ targetUserId: recipientId, expectedCollaborationRevision: issue.collaboration_revision });
  await user.click(within(confirmation).getByRole("button", { name: "Check original result" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(fetcher.mock.calls.some(([url, init]) => url.endsWith(`/operations/${draft!.requestId}`) && (!init?.method || init.method === "GET"))).toBe(true);
});

// The person returning information answers the open request, so the return
// form shows that request's note and requester, and says when the saved status
// is gone and the issue falls back to another one.
function askedIssue(request: { note: string; return_status: string; return_status_fallback: boolean }) {
  const requester = { ...account, user_id: recipientId, name: "Requester" };
  return parseCollaborationIssue({ human_delivery_version: 1, id, title: "Needs input", description: "Body", status: "blocked", status_category: "blocked", priority: "none", source_workspace: { id, name: "Source", identifier: "SRC-1" }, creator: requester, handler: account,
    collaboration_revision: "9007199254740993", lifecycle_epoch: "1", write_context: { participant_epoch: "2", account_epoch: "3" }, session: { id, queue_state: "paused", control_version: "1" },
    capabilities: { ...caps, return_information: true },
    current_information_request: { id: "00000000-0000-4000-8000-000000000009", requester, recipient: account, created_at: "2026-10-29T00:00:00Z", ...request } })!;
}

async function openReturnForm(issue: ReturnType<typeof askedIssue>, locale: "en" | "zh-Hans" = "en") {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockImplementation(async () => new Response(JSON.stringify({ action: "return_information", status_options_version: "a".repeat(64), default_status: "in_progress",
    options: [{ key: "in_progress", name: "In progress", category: "in_progress" }] })))));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue} /></QueryClientProvider>, { locale });
  await userEvent.setup().click(screen.getByRole("button", { name: locale === "zh-Hans" ? "提交补充信息" : "Submit information" }));
}

it("shows the open information request to the person returning it", async () => {
  const asked = askedIssue({ note: "Which database version did you test against?", return_status: "in_progress", return_status_fallback: false });
  expect(asked.current_information_request?.note).toBe("Which database version did you test against?");
  await openReturnForm(asked);
  expect(await screen.findByText(/Which database version did you test against\?/)).toBeInTheDocument();
  expect(screen.getByText("Requested by Requester")).toBeInTheDocument();
  expect(screen.getByLabelText("Status after this action")).toHaveTextContent("In progress");
  expect(screen.getByLabelText("Note")).toHaveAccessibleDescription(/Which database version did you test against\?/);
  expect(screen.queryByText(/no longer available/)).toBeNull();
});

it("opens the same formal information form from the card action without submitting on open", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const asked = askedIssue({ note: "Which code format is required?", return_status: "in_progress", return_status_fallback: false });
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ action: "return_information", status_options_version: "a".repeat(64), default_status: "in_progress",
    options: [{ key: "in_progress", name: "In progress", category: "in_progress" }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={asked}
    information={actions => <button disabled={actions.disabled || !actions.returnInformation} onClick={event => actions.returnInformation?.(event.currentTarget)}>Reply from information card</button>} /></QueryClientProvider>);
  const button = screen.getByRole("button", { name: "Reply from information card" });
  await userEvent.click(button);
  expect(await screen.findByRole("form", { name: "Submit information" })).toBeVisible();
  expect(screen.getByLabelText("Note")).toHaveAccessibleDescription(/Which code format is required/);
  expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
});

it("says where the issue returns when the request's saved status is gone", async () => {
  await openReturnForm(askedIssue({ note: "", return_status: "in_progress", return_status_fallback: true }));
  expect(await screen.findByText("The status saved with this request is no longer available, so the issue returns to In progress.")).toBeInTheDocument();
  expect(screen.getByText("The request has no note.")).toBeInTheDocument();
});

it("localizes the information return fallback and selection in Chinese", async () => {
  await openReturnForm(askedIssue({ note: "", return_status: "in_progress", return_status_fallback: true }), "zh-Hans");
  expect(await screen.findByText("请求时保存的状态已不可用，返回后任务状态为：进行中。")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "操作后状态" })).toHaveTextContent("进行中");
  expect(screen.queryByText("In progress")).not.toBeInTheDocument();
});


it("keeps cancellation in More actions when it is the only secondary action", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn()));
  const source = { ...issue, capabilities: { ...issue.capabilities, change_status: false, transfer: false, invite: false, edit: false, remove_participants: false } };
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  expect(screen.queryByRole("button", { name: "Cancel issue" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
  const menu = await screen.findByRole("menu");
  expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
  expect(within(menu).getByRole("menuitem", { name: "Cancel issue" })).toBeVisible();
  expect(within(menu).queryByRole("separator")).not.toBeInTheDocument();
});

it("opens a menu action in one dialog and restores the persistent menu trigger on Escape", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn()));
  const user = userEvent.setup();
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...issue, start_date: null, due_date: null }} /></QueryClientProvider>);
  const trigger = screen.getByRole("button", { name: "More actions" });
  trigger.focus();
  await user.keyboard("{Enter}");
  const items = await screen.findAllByRole("menuitem");
  expect(items.at(-1)).toHaveAccessibleName("Cancel issue");
  expect(items.at(-1)?.previousElementSibling).toHaveAttribute("role", "separator");
  await user.click(await screen.findByRole("menuitem", { name: "Edit issue" }));
  expect(await screen.findByRole("dialog", { name: "Edit issue" })).toBeVisible();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Edit issue" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps a submission modal open during the request and allows dismissal of an uncertain result", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  let reject!: (error: Error) => void;
  const fetch = vi.fn(() => new Promise<Response>((_resolve, rejectRequest) => { reject = rejectRequest; }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const user = userEvent.setup();
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...issue, start_date: null, due_date: null }} /></QueryClientProvider>);
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit issue" }));
  const dialog = screen.getByRole("dialog", { name: "Edit issue" });
  await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(within(dialog).getByRole("button", { name: "Close" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(dialog).toBeVisible();
  await act(async () => reject(new TypeError("Response lost")));
  expect(await within(dialog).findByRole("button", { name: "Check original result" })).toBeEnabled();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Check original result" })).toBeEnabled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Check original result" })).toHaveFocus());
  expect(fetch).toHaveBeenCalledOnce();
});

it("embeds the source action in its existing dialog without creating another modal", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn()));
  const dismissed = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}><Dialog open><DialogContent aria-describedby={undefined} showCloseButton={false}>
    <DialogTitle>Source action</DialogTitle>
    <CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...issue, start_date: null, due_date: null }} initialAction="edit" embedded onDismiss={dismissed} />
  </DialogContent></Dialog></QueryClientProvider>);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByRole("dialog", { name: "Source action" })).toContainElement(screen.getByRole("form", { name: "Edit issue" }));
  await userEvent.click(within(screen.getByRole("form", { name: "Edit issue" })).getByRole("button", { name: "Close" }));
  expect(dismissed).toHaveBeenCalledOnce();
});

it("S2 shows stored stage blockers while keeping the completion note editable", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, ai_policy: "manual" as const, delivery: { current: null, latest: null, has_history: false } };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(new URL(url).pathname.endsWith("status-options")
    ? { action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] }
    : { code: "stage_incomplete", status: 409, collaboration_revision: "9007199254740994", stage_blockers: [{ code: "stage_ci_missing", stage: "code_review" }], stage_blockers_truncated: false }), { status: init?.method === "POST" ? 409 : 200 }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Record result and complete" }));
  const form = await screen.findByRole("form", { name: "Record result and complete" });
  await userEvent.type(within(form).getByLabelText("Completion note"), "Keep my result");
  await userEvent.click(within(form).getByRole("button", { name: "Complete task" }));
  expect(await within(form).findByText(/CI evidence is missing for this code version/)).toBeVisible();
  expect(within(form).getByText(/HTTP 409.*stage_incomplete/)).toBeVisible();
  expect(within(form).getByLabelText("Completion note")).toHaveValue("Keep my result");
  expect(screen.queryByText("Action confirmed.")).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("closes acceptance before focusing discussion and retains the original form when reopened", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const,
    delivery: { current: submission, latest: submission, has_history: true } };
  const fetch = vi.fn(async () => new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done",
    options: [{ key: "done", name: "Done", category: "done" }, { key: "accepted", name: "Accepted by client", category: "done" }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = vi.fn(() => {
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    document.getElementById("pending-discussion")?.focus();
  });
  renderWithI18n(<QueryClientProvider client={client}>
    <CollaborationWorkflow scope={collaborationScope(id)} issue={source} discussion={{ count: 1, coverage: "complete", onView: view }} />
    <section id="pending-discussion" tabIndex={-1}>Pending discussion</section>
  </QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Accept and complete" }));
  const form = await screen.findByRole("dialog", { name: "Accept and complete" });
  await userEvent.click(await within(form).findByRole("combobox", { name: "Status after this action" }));
  await userEvent.click(await screen.findByRole("option", { name: "Accepted by client" }));
  expect(within(form).getByRole("button", { name: "Accept and complete" })).toBeEnabled();
  await userEvent.click(within(form).getByRole("button", { name: "View discussion" }));
  await waitFor(() => expect(view).toHaveBeenCalledOnce());
  expect(screen.getByText("Pending discussion")).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "Accept and complete" }));
  const reopened = await screen.findByRole("dialog", { name: "Accept and complete" });
  expect(within(reopened).getByRole("combobox", { name: "Status after this action" })).toHaveTextContent("Accepted by client");
  expect(fetch.mock.calls).not.toEqual([]);
});

it("reopens unknown acceptance recovery after viewing discussion without replacing the original request", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  const source = { ...issue, status: "in_review", status_category: "in_review" as const,
    delivery: { current: submission, latest: submission, has_history: true } };
  let receiptAvailable = false;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("status-options")) return new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done",
      options: [{ key: "done", name: "Done", category: "done" }, { key: "accepted", name: "Accepted by client", category: "done" }] }));
    if (path.includes("/operations/") && receiptAvailable) return new Response(JSON.stringify({ code: "completed", status: 200,
      collaboration_revision: "9007199254740994", delivery_confirmation: { submission_id: submissionId, attachment_ids: [] } }));
    if (path.endsWith("/lifecycle") && init?.method === "POST" || path.includes("/operations/")) throw new TypeError("Response lost");
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = vi.fn();
  const content = (value: typeof source) => <QueryClientProvider client={client}>
    <CollaborationWorkflow scope={scope} issue={value} renderLayout={deliveryLayout} discussion={{ count: 1, coverage: "complete", onView: view }} />
  </QueryClientProvider>;
  const mounted = renderWithI18n(content(source));
  await userEvent.click(screen.getByRole("button", { name: "Accept and complete" }));
  const form = await screen.findByRole("dialog", { name: "Accept and complete" });
  await userEvent.click(await within(form).findByRole("combobox", { name: "Status after this action" }));
  await userEvent.click(await screen.findByRole("option", { name: "Accepted by client" }));
  await userEvent.click(within(form).getByRole("button", { name: "Accept and complete" }));
  await within(form).findByRole("button", { name: "Check original result" });
  const [original] = readCollaborationDrafts({ ...scope, issueId: id });
  expect(original?.payload).toMatchObject({ status: "accepted", submissionId });
  await userEvent.click(within(form).getByRole("button", { name: "View discussion" }));
  await waitFor(() => expect(view).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "Accept and complete" })).toBeDisabled();
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  expect(within(screen.getByTestId("current-delivery-actions")).getByRole("button", { name: "Check original result" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Check original result" }));
  const recovered = await screen.findByRole("dialog", { name: "Accept and complete" });
  expect(recovered).toBe(form);
  expect(within(recovered).getByRole("combobox", { name: "Status after this action" })).toHaveTextContent("Accepted by client");
  await waitFor(() => expect(within(recovered).getByRole("button", { name: "Check original result" })).toBeEnabled());
  expect(readCollaborationDrafts({ ...scope, issueId: id })).toEqual([original]);
  await userEvent.click(within(within(recovered).getByRole("form")).getByRole("button", { name: "Close" }));
  const recovery = within(screen.getByTestId("current-delivery-actions")).getByRole("button", { name: "Check original result" });
  await waitFor(() => expect(recovery).toHaveFocus());
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  // A live permission change removes review controls, but retains original GET recovery.
  mounted.rerender(content({ ...source, capabilities: { ...source.capabilities, complete: false } }));
  expect(screen.queryByRole("button", { name: "Accept and complete" })).not.toBeInTheDocument();
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  receiptAvailable = true;
  await userEvent.click(screen.getByRole("button", { name: "Check original result" }));
  await screen.findByText("Action confirmed.");
  expect(readCollaborationDrafts({ ...scope, issueId: id })).toEqual([]);
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  const reads = fetch.mock.calls.filter(([url]) => url.includes("/operations/"));
  expect(reads).toHaveLength(2);
  for (const [url, init] of reads) {
    expect(url).toContain(`/operations/${original!.requestId}`);
    expect(init?.method ?? "GET").toBe("GET");
  }
});

it.each([false, true])("preserves recovery focus across a completed projection after dialog exit without stealing a moved focus (moved: %s)", async moved => {
  setApiInstance(new ApiClient("https://server.example"));
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value(this: Element) {
    return this.matches('[data-slot="dialog-content"][data-closed]') ? [{ finished: new Promise<void>(resolve => setTimeout(resolve, 60)) }] : [];
  } });
  const removeChild = Node.prototype.removeChild;
  vi.spyOn(Node.prototype, "removeChild").mockImplementation(function(this: Node, child: Node) {
    const active = document.activeElement;
    if (active && active !== document.body && child.contains(active)) active.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    return removeChild.call(this, child);
  } as typeof removeChild);
  const source: CollaborationIssue = { ...issue, status: "in_review", status_category: "in_review",
    delivery: { current: submission, latest: submission, has_history: true } };
  const fetch = vi.fn(async (url: string) => {
    if (url.includes("status-options")) return new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] }));
    throw new TypeError("Response lost");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const content = (value: CollaborationIssue) => <QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={value} renderLayout={deliveryLayout} /><button>Another control</button></QueryClientProvider>;
  const mounted = renderWithI18n(content(source));
  await userEvent.click(screen.getByRole("button", { name: "Accept and complete" }));
  const form = await screen.findByRole("form", { name: "Accept and complete" });
  await waitFor(() => expect(within(form).getByRole("button", { name: "Accept and complete" })).toBeEnabled());
  await userEvent.click(within(form).getByRole("button", { name: "Accept and complete" }));
  await within(form).findByRole("button", { name: "Check original result" });
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const originalRecovery = screen.getByRole("button", { name: "Check original result" });
  await waitFor(() => expect(originalRecovery).toHaveFocus());
  if (moved) await userEvent.click(screen.getByRole("button", { name: "Another control" }));
  mounted.rerender(content({ ...source, status: "done", status_category: "done", delivery: { current: null, latest: submission, has_history: true }, capabilities: { ...source.capabilities, complete: false } }));
  const recovery = screen.getByRole("button", { name: "Check original result" });
  expect(screen.getByTestId("current-delivery-actions")).not.toContainElement(recovery);
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  await waitFor(() => expect(moved ? screen.getByRole("button", { name: "Another control" }) : recovery).toHaveFocus());
});

it("returns focus to the sole surviving recovery control when refreshed facts remove the delivery footer", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source: CollaborationIssue = { ...issue, status: "in_review", status_category: "in_review",
    delivery: { current: submission, latest: submission, has_history: true } };
  const fetch = vi.fn(async (url: string) => {
    if (url.includes("status-options")) return new Response(JSON.stringify({ action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] }));
    throw new TypeError("Response lost");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const content = (value: CollaborationIssue) => <QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={value} renderLayout={deliveryLayout} /></QueryClientProvider>;
  const mounted = renderWithI18n(content(source));
  await userEvent.click(screen.getByRole("button", { name: "Accept and complete" }));
  const form = await screen.findByRole("form", { name: "Accept and complete" });
  await waitFor(() => expect(within(form).getByRole("button", { name: "Accept and complete" })).toBeEnabled());
  await userEvent.click(within(form).getByRole("button", { name: "Accept and complete" }));
  await within(form).findByRole("button", { name: "Check original result" });
  mounted.rerender(content({ ...source, status: "in_progress", status_category: "in_progress", delivery: { current: null, latest: submission, has_history: true }, capabilities: { ...source.capabilities, complete: false } }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const recovery = screen.getByRole("button", { name: "Check original result" });
  expect(screen.getByTestId("current-delivery-actions")).not.toContainElement(recovery);
  expect(document.querySelectorAll("[data-workflow-recovery]")).toHaveLength(1);
  await waitFor(() => expect(recovery).toHaveFocus());
});

it("keeps the formal result until an applied transfer is retired, then allows retry", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  const proposal = preparePersonalWorkTransfer({ ...scope, issueId: issue.id }, { kind: "delivery", target: { workspaceId: id, issueId: id }, result: "Selected fix", basis: "" });
  const form = { ...newCollaborationDeliveryForm({ ...scope, context: { kind: "issue", issueId: issue.id, sourceWorkspaceId: issue.source_workspace.id } }, "result"), content: "Reviewed completion note", personalWorkTransferIds: [proposal.transferId] };
  saveCollaborationDeliveryRecord(form);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { code: "completed", status: 200, collaboration_revision: "9007199254740994" } : new URL(url).pathname.endsWith("status-options") ? { action: "complete", status_options_version: "a".repeat(64), default_status: "done", options: [{ key: "done", name: "Done", category: "done" }] } : { attachments: [] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const remove = Storage.prototype.removeItem;
  const failure = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function(this: Storage, key: string) { if (key.startsWith("multica_personal_work:")) throw new Error("storage unavailable"); remove.call(this, key); });
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={issue} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Record result and complete" }));
  const dialog = await screen.findByRole("form", { name: "Record result and complete" });
  await userEvent.click(within(dialog).getByRole("button", { name: "Complete task" }));
  expect(await within(dialog).findByText("Your draft could not be saved. Keep this page open and retry.")).toBeVisible();
  expect(within(dialog).getByLabelText("Completion note")).toHaveValue("Reviewed completion note");
  expect(fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(0);
  failure.mockRestore();
  await userEvent.click(within(dialog).getByRole("button", { name: "Complete task" }));
  await waitFor(() => expect(fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(1));
});

// The actual SourceAction and Workflow own this regression, not a mocked form.
it("preserves a real source edit through removal cancellation, locks dismissal while sending and closes on success", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const participant = { ...account, user_id: recipientId, name: "Source collaborator", account_active: true };
  let resolveRemoval!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { resolveRemoval = resolve; });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/remove") && init?.method === "POST") return pending;
    if (url.endsWith("/participants")) return new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [participant] }));
    if (new URL(url).pathname.endsWith(`/issues/${id}`)) return new Response(JSON.stringify({ ...issue, start_date: null, due_date: null }));
    throw new Error(`Unexpected source action read ${url}`);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const dismissed = vi.fn();
  function Source() {
    const [open, setOpen] = useState(true);
    return <SourceCollaborationActionDialog action={open ? { issueId: id, action: "edit" } : null} close={() => { dismissed(); setOpen(false); }} />;
  }
  renderWithI18n(<QueryClientProvider client={client}><Source /></QueryClientProvider>);
  const user = userEvent.setup();
  const form = await screen.findByRole("form", { name: "Edit issue" });
  const title = within(form).getByRole("textbox", { name: "Title" });
  await user.clear(title);
  await user.type(title, "Unsent source edit");
  const openRemoval = async () => {
    await user.click(screen.getByRole("button", { name: "Participants" }));
    expect(screen.queryByRole("button", { name: "Add participant" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Actions for Source collaborator" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove Source collaborator" }));
    return screen.findByRole("alertdialog", { name: "Remove Source collaborator?" });
  };
  let confirmation = await openRemoval();
  await waitFor(() => expect(within(confirmation).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(screen.getByRole("form", { name: "Edit issue" })).toBe(form);
  expect(within(form).getByRole("textbox", { name: "Title" })).toBe(title);
  expect(title).toHaveValue("Unsent source edit");
  expect(dismissed).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Participants" })).toHaveFocus());
  confirmation = await openRemoval();
  await user.click(within(confirmation).getByRole("button", { name: "Remove participant" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1));
  await user.keyboard("{Escape}{Escape}");
  expect(confirmation).toBeVisible();
  expect(dismissed).not.toHaveBeenCalled();
  expect(title).toHaveValue("Unsent source edit");
  await act(async () => resolveRemoval(new Response(JSON.stringify({ code: "participant_removed", status: 200, collaboration_revision: "9007199254740994" }))));
  await waitFor(() => expect(dismissed).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("hands the header roster to the existing invitation and returns focus on cancel", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/participants")) return new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [{ ...account, account_active: true }] }));
    if (url.includes("/recipients/search")) return new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, scope: "directory", source_member: true, recent: [], recipients: [], next_cursor: null }));
    throw new Error(`Unexpected invite read ${url}`);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue} renderHeader={participants => <div data-testid="participant-header">{participants}</div>} /></QueryClientProvider>);
  const user = userEvent.setup();
  const trigger = within(screen.getByTestId("participant-header")).getByRole("button", { name: "Participants" });
  expect(screen.getAllByRole("button", { name: "Participants" })).toHaveLength(1);
  await user.click(trigger);
  const popup = await screen.findByRole("dialog", { name: "Participants" });
  await user.click(within(popup).getByRole("button", { name: "Add participant" }));
  const invitation = await screen.findByRole("dialog", { name: "Add participant" });
  expect(screen.queryByRole("dialog", { name: "Participants" })).not.toBeInTheDocument();
  expect(within(invitation).getByRole("button", { name: "Recipient" })).toBeVisible();
  await user.click(within(within(invitation).getByRole("form")).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("keeps an old-server roster readable without exposing unsupported removal", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const participant = { ...account, user_id: recipientId, name: "Legacy participant", account_active: true };
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [participant] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...issue, human_delivery_version: undefined }} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Participants" }));
  expect(await screen.findByText("Legacy participant")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Actions for Legacy participant" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add participant" })).not.toBeInTheDocument();
  expect(fetcher.mock.calls).toHaveLength(1);
});

it("returns to the roster entry when invitation permission is lost during its closing animation", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  let finishClosing!: () => void;
  let closing = false;
  const finished = new Promise<void>(resolve => { finishClosing = resolve; });
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value(this: Element) {
    if (!this.matches('[data-slot="popover-content"][data-closed]')) return [];
    closing = true;
    return [{ finished }];
  } });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [{ ...account, account_active: true }] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const ui = (invite: boolean) => <QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={{ ...issue, capabilities: { ...issue.capabilities, invite } }} /></QueryClientProvider>;
  const mounted = renderWithI18n(ui(true));
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Participants" });
  await user.click(trigger);
  const popup = await screen.findByRole("dialog", { name: "Participants" });
  await user.click(within(popup).getByRole("button", { name: "Add participant" }));
  await waitFor(() => expect(closing).toBe(true));
  mounted.rerender(ui(false));
  await act(async () => finishClosing());
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(fetcher.mock.calls).toHaveLength(1);
});

it("uses only confirmed roster snapshots and hides stale counts during refresh, error and revision changes", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const scope = collaborationScope(id);
  let resolveRead!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { resolveRead = resolve; }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const ui = (revision = issue.collaboration_revision) => <QueryClientProvider client={client}><CollaborationWorkflow scope={scope} issue={{ ...issue, collaboration_revision: revision }} /></QueryClientProvider>;
  const mounted = renderWithI18n(ui());
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Participants" });
  expect(trigger).not.toHaveAttribute("aria-describedby");
  expect(fetcher).not.toHaveBeenCalled();
  await user.click(trigger);
  expect(await screen.findByRole("status")).toHaveTextContent("Loading");
  await act(async () => resolveRead(new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision,
    participants: [{ ...account, account_active: true }, { ...account, user_id: recipientId, name: "Unavailable person", account_active: false }] }))));
  await waitFor(() => expect(trigger).toHaveAccessibleDescription("Last confirmed: 2 participants. Open to refresh the list."));
  expect(screen.getAllByText("You")).toHaveLength(1);
  expect(screen.getByText("Account unavailable")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Close participants" }));
  expect(trigger).toHaveAccessibleDescription("Last confirmed: 2 participants. Open to refresh the list.");
  expect(fetcher).toHaveBeenCalledTimes(1);
  await user.click(trigger);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(trigger).not.toHaveAttribute("aria-describedby");
  expect(screen.getByText("Refreshing participants…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Actions for Unavailable person" })).toBeDisabled();
  await act(async () => resolveRead(new Response(JSON.stringify({ error: "temporary" }), { status: 500 })));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(trigger).not.toHaveAttribute("aria-describedby");
  expect(screen.getByText("Unavailable person")).toBeVisible();
  await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  await act(async () => resolveRead(new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [] }))));
  expect(await screen.findByText("No participants.")).toBeVisible();
  expect(trigger).toHaveAccessibleDescription("Last confirmed: 0 participants. Open to refresh the list.");
  mounted.rerender(ui("9007199254740994"));
  expect(trigger).not.toHaveAttribute("aria-describedby");
  expect(screen.getByText("Showing the last read list. Refresh before managing participants.")).toBeVisible();
});

it("closes a retained hidden participant popup without reviving it on return", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [{ ...account, account_active: true }] })))));
  const ui = (visible: boolean) => <QueryClientProvider client={client}><PopupVisibilityProvider visible={visible}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue} /></PopupVisibilityProvider></QueryClientProvider>;
  const mounted = renderWithI18n(ui(true));
  await userEvent.click(screen.getByRole("button", { name: "Participants" }));
  expect(await screen.findByRole("dialog", { name: "Participants" })).toBeVisible();
  mounted.rerender(ui(false));
  expect(screen.queryByRole("dialog", { name: "Participants" })).not.toBeInTheDocument();
  mounted.rerender(ui(true));
  expect(screen.queryByRole("dialog", { name: "Participants" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Participants" })).toHaveAttribute("aria-expanded", "false");
});

it("closes only the readonly roster across breakpoints and preserves an already opened invitation", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const listeners = new Set<() => void>();
  vi.stubGlobal("innerWidth", 1360);
  vi.stubGlobal("matchMedia", (query: string) => ({ media: query, matches: false, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    addEventListener: (_name: string, listener: () => void) => { if (query.includes("767px")) listeners.add(listener); },
    removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener) }));
  const resize = async (width: number) => { await act(async () => { vi.stubGlobal("innerWidth", width); listeners.forEach(listener => listener()); }); };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (url: string) => {
    if (url.endsWith("/participants")) return new Response(JSON.stringify({ protocol_version: 1, issue_id: id, collaboration_revision: issue.collaboration_revision, participants: [{ ...account, account_active: true }] }));
    return new Response(JSON.stringify({ issue_id: id, source_workspace_id: id, scope: "directory", source_member: true, recent: [], recipients: [], next_cursor: null }));
  })));
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={issue} /></QueryClientProvider>);
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: "Participants" });
  await user.click(trigger);
  expect(await screen.findByRole("dialog", { name: "Participants" })).toHaveAttribute("data-slot", "popover-content");
  await resize(390);
  expect(screen.queryByRole("dialog", { name: "Participants" })).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  const sheet = await screen.findByRole("dialog", { name: "Participants" });
  expect(sheet).toHaveAttribute("data-slot", "sheet-content");
  expect(sheet).toHaveAttribute("data-side", "bottom");
  expect(within(sheet).queryByRole("button", { name: /Maximize/ })).not.toBeInTheDocument();
  await user.click(within(sheet).getByRole("button", { name: "Add participant" }));
  const invitation = await screen.findByRole("dialog", { name: "Add participant" });
  const form = within(invitation).getByRole("form");
  await resize(1360);
  expect(screen.getByRole("dialog", { name: "Add participant" })).toBe(invitation);
  expect(within(invitation).getByRole("form")).toBe(form);
  expect(screen.queryByRole("dialog", { name: "Participants" })).not.toBeInTheDocument();
});

it("transitions directly to in_progress on Start work when only one in-progress status exists and renders toolbarAction in the action bar", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "PATCH"
    ? { code: "status_changed", status: 200, collaboration_revision: "9007199254740994" }
    : { action: "change_status", status_options_version: "b".repeat(64), default_status: "todo", options: [
      { key: "todo", name: "Todo", category: "todo" },
      { key: "in_progress", name: "In Progress", category: "in_progress" },
    ] })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetcher));
  const source = { ...issue, creator: { ...account, user_id: recipientId }, capabilities: { ...issue.capabilities, complete: false } };
  renderWithI18n(<QueryClientProvider client={client}><CollaborationWorkflow scope={collaborationScope(id)} issue={source}
    toolbarAction={<button type="button">Develop with my Agent</button>} /></QueryClientProvider>);
  const user = userEvent.setup();
  expect(screen.getByRole("button", { name: "Develop with my Agent" })).toBeVisible();
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).includes("status-options"))).toBe(true));
  await user.click(screen.getByRole("button", { name: "Start work" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1));
  expect(screen.queryByRole("dialog", { name: "Start work" })).not.toBeInTheDocument();
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ status: "in_progress", status_options_version: "b".repeat(64) });
});

it("places More actions in renderHeader during deliveryLayout instead of rendering an empty standalone workflow bar", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const source = { ...issue, status: "in_review", status_category: "in_review" as const, ai_policy: "manual" as const,
    delivery: { current: submission, latest: submission, has_history: true }, capabilities: { ...issue.capabilities, return_acceptance: true, change_ai_policy: true } };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({})))));
  renderWithI18n(<QueryClientProvider client={client}>
    <CollaborationWorkflow scope={collaborationScope(id)} issue={source} renderLayout={deliveryLayout}
      renderHeader={(participants, headerActions) => <header data-testid="delivery-header">{participants}<div data-testid="header-actions">{headerActions}</div></header>} />
  </QueryClientProvider>);
  const headerActions = screen.getByTestId("header-actions");
  const trigger = within(headerActions).getByRole("button", { name: "More actions" });
  expect(trigger).toBeVisible();
  expect(screen.getAllByRole("button", { name: "More actions" })).toHaveLength(1);
  const workflowSection = screen.getByRole("region", { name: "Issue actions" });
  expect(within(workflowSection).queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  expect(workflowSection).toBeEmptyDOMElement();
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Edit issue" }));
  expect(await screen.findByRole("form", { name: "Edit issue" })).toBeVisible();
});
