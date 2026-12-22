import { useImperativeHandle, forwardRef } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { ApiError } from "@multica/core/api";
import type { SelectionOperation } from "@multica/core/selection-actions";
import { createIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { renderWithI18n } from "../test/i18n";
import { SelectionTaskActions } from "./selection-task-actions";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), comment: vi.fn(), source: vi.fn(), receipt: vi.fn(), close: vi.fn(), uploading: false,
  createPreview: vi.fn(), commentPreview: vi.fn(), currentScope: true,
  attachments: [] as import("@multica/core/types").Attachment[],
  target: { id: "target", workspace_id: "workspace", identifier: "MUL-1", title: "Destination", status: "backlog", collaboration: null },
  otherTarget: { id: "other-target", workspace_id: "workspace", identifier: "MUL-2", title: "Another destination", status: "backlog", collaboration: null },
}));
let operationNumber = 0;
const memory = new Map<string, string>();
const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); } };
let domainDraft = createIssueDraftStore("test", storage);
const operationStore = create<{ operation: SelectionOperation; defaultCreateIntent: "create_only" | "create_and_start"; preferenceStatus: string }>(() => ({ operation: {} as SelectionOperation, defaultCreateIntent: "create_only", preferenceStatus: "idle" }));
const storeActions = {
  beginSubmission: (id: string) => {
    const current = operationStore.getState().operation;
    if (current.id !== id || current.status !== "draft") return null;
    const next = { ...current, status: "submitting" as const };
    operationStore.setState({ operation: next }); return next;
  },
  finishSubmission: (_id: string, _scope: unknown, result: Partial<SelectionOperation>) => operationStore.setState(state => ({ operation: { ...state.operation, ...result } })),
  update: (_id: string, _scope: unknown, patch: Partial<SelectionOperation>) => { operationStore.setState(state => ({ operation: { ...state.operation, ...patch } })); return true; },
  saveDefault: async (intent: "create_only" | "create_and_start") => { operationStore.setState({ defaultCreateIntent: intent }); return true; },
};
vi.mock("@multica/core/selection-actions", async () => ({
  ...await import("@multica/core/selection-actions/reference"),
  isSelectionScopeCurrent: () => mocks.currentScope,
  selectionSourceAccessOptions: () => ({ queryKey: ["source"], queryFn: mocks.source, staleTime: 0 }),
  useSelectionActionStore: Object.assign((select: (state: ReturnType<typeof operationStore.getState>) => unknown) => operationStore(select), { getState: () => ({ ...operationStore.getState(), ...storeActions }) }),
}));
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/api")>(),
  api: { getSessionScope: () => "session" },
}));
vi.mock("@multica/core/issues/stores/selection-draft-store", () => ({ getSelectionIssueDraftStore: () => domainDraft }));
vi.mock("@multica/core/issues/mutations", () => ({ useCreateIssue: () => ({ mutateAsync: mocks.create }), useCreateComment: () => ({ mutateAsync: mocks.comment }) }));
vi.mock("@multica/core/issues/queries", async () => ({
  ...await import("@multica/core/issues/selection-actions"),
  selectionCreatePreviewOptions: (_scope: unknown, type: string, id: string, enabled: boolean) => ({ queryKey: ["create-preview", type, id], queryFn: mocks.createPreview, enabled: enabled && !!id, staleTime: 0 }),
  selectionIssueCandidatesOptions: (_scope: unknown, search: string) => ({
    queryKey: ["candidates", search], initialPageParam: 0, getNextPageParam: () => undefined,
    queryFn: async () => ({ issues: [mocks.target, mocks.otherTarget].filter(issue => issue.title.toLowerCase().includes(search.toLowerCase())), nextOffset: undefined }),
  }),
  selectionIssueTargetOptions: (_scope: unknown, id: string) => ({ queryKey: ["target", id], queryFn: async () => id === mocks.otherTarget.id ? mocks.otherTarget : mocks.target, enabled: !!id, staleTime: 0 }),
  selectionCommentPreviewOptions: (_scope: unknown, id: string, content: string, enabled: boolean) => ({ queryKey: ["comment-preview", id, content], queryFn: mocks.commentPreview, enabled, staleTime: 0 }),
  selectionReceiptOptions: () => ({ queryKey: ["receipt"], queryFn: mocks.receipt, enabled: false }),
}));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ issueDetail: (id: string) => `/space/issues/${id}` }) }));
vi.mock("@multica/core/workspace/hooks", () => ({ useActorName: () => ({ getActorName: () => "Executor" }) }));
vi.mock("../navigation", () => ({ AppLink: ({ href, children, className, onClick }: { href: string; children: React.ReactNode; className?: string; onClick?: () => void }) => <a href={href} className={className} onClick={onClick}>{children}</a> }));
vi.mock("../modals/create-issue", () => ({
  manualDialogContentClass: () => "manual-dialog-size",
  ManualCreatePanel: ({ submission }: { submission: { context: React.ReactNode; blocked: boolean; label: string; onSubmit: (data: unknown) => Promise<boolean> } }) => <>
    {submission.context}<form aria-label="Create issue" onSubmit={event => {
      event.preventDefault();
      void submission.onSubmit({ title: "Draft title", description: "Extra instructions", assignee_type: "agent", assignee_id: "agent" });
    }}><button type="submit" disabled={submission.blocked}>{submission.label}</button></form>
  </>,
}));
vi.mock("../modals/use-issue-create-uploads", () => ({ useIssueCreateUploads: () => ({ attachments: mocks.attachments, handleUpload: vi.fn(), gate: { uploading: mocks.uploading, isBlocked: () => mocks.uploading } }) }));
vi.mock("../editor", () => ({
  useUploadGate: () => ({ uploading: false, isBlocked: () => false, onUploadingChange: vi.fn() }),
  ContentEditor: forwardRef(function MockContentEditor({ defaultValue, onUpdate, "aria-label": label }: { defaultValue: string; onUpdate: (value: string) => void; "aria-label": string }, ref) {
    useImperativeHandle(ref, () => ({ getMarkdown: () => domainDraft.getState().draft.manual.description, flushPendingUpdate: () => undefined }));
    return <textarea aria-label={label} defaultValue={defaultValue} onChange={event => onUpdate(event.target.value)} />;
  }),
  ReadonlyContent: ({ content }: { content: string }) => <div>{content}</div>,
}));

function Harness() {
  const operation = operationStore(state => state.operation);
  return <SelectionTaskActions operation={operation} onClose={mocks.close} />;
}
function setup(action: "create_issue" | "append_issue" = "create_issue", targetId: string | null = "target") {
  const operation: SelectionOperation = {
    id: `operation-${operationNumber++}`, action, draftKey: "isolated", revision: 0,
    scope: { server: "server", viewerId: "viewer", workspaceId: "workspace", generation: 1 },
    excerpt: { version: 1, text: "Selected private text", label: "Private reply", capturedAt: "now", visibility: "private_chat", source: { kind: "chat_reply", sessionId: "chat", messageId: "message" } },
    status: "draft", execution: "none", handoff: "pending", ...(action === "append_issue" && targetId ? { targetId } : {}),
  };
  operationStore.setState({ operation, defaultCreateIntent: "create_only", preferenceStatus: "idle" });
  domainDraft = createIssueDraftStore(operation.id, storage);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return renderWithI18n(<QueryClientProvider client={qc}><Harness /></QueryClientProvider>);
}
beforeEach(() => {
  mocks.source.mockReset().mockResolvedValue(true);
  mocks.create.mockReset().mockResolvedValue({ id: "created" });
  mocks.comment.mockReset().mockResolvedValue({ id: "comment", delegation_receipt: { state: "recorded", comment_id: "comment", key: "key", targets: [] } });
  mocks.createPreview.mockReset().mockResolvedValue({ triggers: [{ issue_id: "", agent_id: "agent", source: "squad", handoff_supported: true }], total_count: 1 });
  mocks.commentPreview.mockReset().mockResolvedValue({ agents: [{ id: "agent", name: "Executor", source: "issue_assignee", reason: "assigned" }], blocked: [] });
  mocks.receipt.mockReset(); mocks.close.mockReset(); mocks.uploading = false; mocks.currentScope = true; mocks.attachments = []; memory.clear();
});

describe("selection task destinations", () => {
  it("keeps the inline issue dropdown collapsed until clicked and reveals the append form after selection", async () => {
    const user = userEvent.setup();
    setup("append_issue", null);
    const append = await screen.findByRole("dialog", { name: "Add to existing issue" });
    expect(screen.queryByRole("dialog", { name: "Choose issue" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Choose issue" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Choose issue" }));
    const search = await screen.findByRole("combobox", { name: "Choose issue" });
    expect(search.closest('[aria-hidden="true"]')).toBeNull();
    await waitFor(() => expect(search).toHaveFocus());
    await user.type(search, "Destination");
    await user.click(await screen.findByRole("option", { name: /Destination/ }));
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Choose issue" })).not.toBeInTheDocument());
    expect(append).toContainElement(await screen.findByRole("textbox", { name: "Instructions" }));
    expect(screen.getByRole("button", { name: "Save note" })).toBeEnabled();
    expect(operationStore.getState().operation.targetId).toBe(mocks.target.id);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.comment).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });
  it("keeps instructions when changing the target and dismisses only the dropdown on Escape", async () => {
    const user = userEvent.setup();
    setup("append_issue");
    const original = await screen.findByRole("textbox", { name: "Instructions" });
    await user.type(original, "Keep the independent processing instructions");
    await user.click(screen.getByRole("button", { name: /Change issue/ }));
    expect(screen.queryByRole("dialog", { name: "Choose issue" })).not.toBeInTheDocument();
    const search = await screen.findByRole("combobox", { name: "Choose issue" });
    expect(search.closest('[aria-hidden="true"]')).toBeNull();
    await waitFor(() => expect(search).toHaveFocus());
    await user.click(await screen.findByRole("option", { name: /Another destination/ }));
    const restored = await screen.findByRole("textbox", { name: "Instructions" });
    expect(restored).toHaveValue("Keep the independent processing instructions");
    expect(operationStore.getState().operation.targetId).toBe(mocks.otherTarget.id);
    await user.type(restored, " and the latest edit");
    const change = screen.getByRole("button", { name: /Change issue/ });
    await user.click(change);
    const nextSearch = await screen.findByRole("combobox", { name: "Choose issue" });
    await waitFor(() => expect(nextSearch).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Choose issue" })).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Instructions" })).toBe(restored);
    expect(restored).toHaveValue("Keep the independent processing instructions and the latest edit");
    await waitFor(() => expect(change).toHaveFocus());
    expect(operationStore.getState().operation.targetId).toBe(mocks.otherTarget.id);
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.comment).not.toHaveBeenCalled();
  });
  it("creates backlog with only selected material and independent instructions, without creator execution", async () => {
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Create only" }).at(-1)!);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    const payload = mocks.create.mock.calls[0]![0];
    expect(payload).toMatchObject({ status: "backlog", title: "Draft title" });
    expect(payload.description).toContain("Selected private text");
    expect(payload.description).toContain("Extra instructions");
    expect(payload).not.toHaveProperty("anchor_comment_id");
    expect(operationStore.getState().operation).toMatchObject({ status: "saved", issueId: "created", execution: "none" });
    const dialog = screen.getByRole("dialog", { name: "Issue created" });
    expect(dialog).not.toHaveClass("manual-dialog-size");
    expect(dialog).toHaveClass("sm:max-w-md");
    const viewLink = screen.getByRole("link", { name: "View issue" });
    expect(viewLink).toHaveAttribute("href", "/space/issues/created");
    expect(screen.getAllByRole("button", { name: "Close" }).length).toBeGreaterThanOrEqual(1);
  });
  it("changes a single action without saving a preference until explicitly requested", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    expect(domainDraft.getState().draft.selectionIntent).toBe("create_and_start");
    expect(operationStore.getState().defaultCreateIntent).toBe("create_only");
    fireEvent.click(screen.getByRole("button", { name: "Set as my default" }));
    await waitFor(() => expect(operationStore.getState().defaultCreateIntent).toBe("create_and_start"));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(["loading", "saving"])("blocks both creation controls and the submit callback while the preference is %s", async preferenceStatus => {
    setup();
    act(() => operationStore.setState({ preferenceStatus }));
    const submit = screen.getAllByRole("button", { name: "Create only" }).at(-1)!;
    expect(submit).toBeDisabled();
    expect(screen.getByRole("button", { name: "Set as my default" })).toBeDisabled();
    fireEvent.click(submit);
    await act(async () => { fireEvent.submit(screen.getByRole("form", { name: "Create issue" })); });
    expect(mocks.source).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(operationStore.getState().operation.status).toBe("draft");
    expect(domainDraft.getState().draft.manual.description).toBe("");
  });
  it("locks before source revalidation and rejects a draft changed during the read", async () => {
    let resolve!: (allowed: boolean) => void;
    mocks.source.mockImplementation(() => new Promise<boolean>(done => { resolve = done; }));
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Create only" }).at(-1)!);
    expect(operationStore.getState().operation.status).toBe("submitting");
    expect(screen.getByRole("button", { name: "Create and start" })).toBeDisabled();
    act(() => domainDraft.getState().setManual({ title: "New draft during recheck" }));
    await act(async () => { resolve(true); });
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("draft"));
    expect(mocks.create).not.toHaveBeenCalled();
    expect(domainDraft.getState().draft.manual.title).toBe("New draft during recheck");
  });
  it("retains an unknown create result and exposes no repeat create button", async () => {
    mocks.create.mockRejectedValue(new Error("lost response"));
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Create only" }).at(-1)!);
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("unknown"));
    expect(screen.getByText(/Result unconfirmed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create only" })).not.toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledOnce();
  });
  it("keeps the create dialog editable and links the existing issue on 409 active_duplicate_issue", async () => {
    mocks.create
      .mockRejectedValueOnce(new ApiError("Duplicate issue", 409, "Conflict", {
        error: "An active issue with this title already exists",
        code: "active_duplicate_issue",
        issue: { id: "existing-issue-id", identifier: "MUL-99", title: "Draft title", status: "todo" },
      }))
      .mockResolvedValueOnce({ id: "created-after-rename" });
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Create only" }).at(-1)!);
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("draft"));
    expect(screen.queryByText(/Result unconfirmed/)).not.toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Duplicate issue");
    expect(alert).toHaveTextContent("MUL-99 – Draft title");
    expect(screen.getByRole("link", { name: /View existing issue/ })).toHaveAttribute("href", "/space/issues/existing-issue-id");
    // Dialog remains editable so the user can resubmit after updating the title.
    const submitBtn = screen.getAllByRole("button", { name: "Create only" }).at(-1)!;
    expect(submitBtn).toBeEnabled();
    fireEvent.click(submitBtn);
    await waitFor(() => expect(operationStore.getState().operation).toMatchObject({ status: "saved", issueId: "created-after-rename" }));
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("requires another review when the fresh creation preview changes the squad leader", async () => {
    setup();
    act(() => domainDraft.getState().setManual({ assigneeType: "squad", assigneeId: "squad" }));
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Create and start" }).at(-1)).toBeEnabled());
    mocks.createPreview.mockResolvedValue({ triggers: [{ issue_id: "", agent_id: "new-leader", source: "squad", handoff_supported: true }], total_count: 1 });
    fireEvent.click(screen.getAllByRole("button", { name: "Create and start" }).at(-1)!);
    await waitFor(() => expect(mocks.createPreview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("draft"));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(["source", "identity"] as const)("does not write when %s authority changes during final verification", async changed => {
    if (changed === "source") mocks.source.mockResolvedValue(false);
    else mocks.source.mockImplementation(async () => { mocks.currentScope = false; return true; });
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: "Create only" }).at(-1)!);
    await waitFor(() => expect(mocks.source).toHaveBeenCalledOnce());
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("draft"));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("appends a root note with a key, keeping the independent instruction draft", async () => {
    setup("append_issue");
    await screen.findByRole("textbox", { name: "Instructions" });
    fireEvent.change(screen.getByRole("textbox", { name: "Instructions" }), { target: { value: "Extra material" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(mocks.comment).toHaveBeenCalledOnce());
    expect(mocks.comment.mock.calls[0]![0]).toMatchObject({ type: "comment", content: expect.stringMatching(/^\/note\n\nExtra material/), requestOptions: { idempotencyKey: expect.any(String) } });
    expect(mocks.comment.mock.calls[0]![0]).not.toHaveProperty("parentId");
    expect(domainDraft.getState().draft.manual.description).toBe("Extra material");
    expect(operationStore.getState().operation.execution).toBe("none");
  });
  it("recovers a lost keyed response by reading the original receipt without another POST", async () => {
    mocks.comment.mockRejectedValue(new Error("lost"));
    mocks.receipt.mockResolvedValue({ state: "unknown", comment_id: "saved-comment", targets: [] });
    setup("append_issue");
    await screen.findByRole("button", { name: "Save note" });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await screen.findByRole("button", { name: "Check result" });
    fireEvent.click(screen.getByRole("button", { name: "Check result" }));
    await waitFor(() => expect(operationStore.getState().operation).toMatchObject({ status: "saved", commentId: "saved-comment", execution: "none" }));
    expect(mocks.comment).toHaveBeenCalledOnce();
    expect(mocks.receipt).toHaveBeenCalledOnce();
  });
  it("requires another review when an unchanged agent gains a different trigger reason", async () => {
    setup("append_issue");
    await screen.findByRole("textbox", { name: "Instructions" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Request processing" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Request processing" })).toBeEnabled());
    mocks.commentPreview.mockResolvedValue({ agents: [{ id: "agent", name: "Executor", source: "mention_squad_leader", reason: "new squad routing" }], blocked: [] });
    fireEvent.click(screen.getByRole("button", { name: "Request processing" }));
    await waitFor(() => expect(mocks.commentPreview.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("draft"));
    expect(mocks.comment).not.toHaveBeenCalled();
  });
  it("keeps attachments and the body after an unkeyed response is lost", async () => {
    mocks.attachments = [{ id: "attachment", workspace_id: "workspace", filename: "report.txt", content_type: "text/plain", size_bytes: 10, url: "/files/report.txt", markdown_url: "/api/attachments/attachment/download", download_url: "", issue_id: null, comment_id: null, chat_session_id: null, chat_message_id: null, uploader_type: "member", uploader_id: "viewer", created_at: "now" }];
    mocks.comment.mockRejectedValue(new Error("lost attachment response"));
    setup("append_issue");
    const input = await screen.findByRole("textbox", { name: "Instructions" });
    fireEvent.change(input, { target: { value: "[report.txt](/api/attachments/attachment/download)" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(operationStore.getState().operation.status).toBe("unknown"));
    expect(mocks.comment.mock.calls[0]![0]).toMatchObject({ attachmentIds: ["attachment"], requestOptions: { idempotencyKey: undefined } });
    expect(domainDraft.getState().draft.manual.description).toBe("[report.txt](/api/attachments/attachment/download)");
    expect(domainDraft.getState().draft.selectionSubmission?.attachmentIds).toEqual(["attachment"]);
    expect(screen.queryByRole("button", { name: "Check result" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save note" })).not.toBeInTheDocument();
    expect(mocks.comment).toHaveBeenCalledOnce();
  });
});
