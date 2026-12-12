import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import enModals from "../locales/en/modals.json";
import { useIssueDraftWorkspace } from "./use-issue-draft-workspace";

const prepare = vi.hoisted(() => vi.fn());
const close = vi.fn();
const sendOriginal = vi.fn();
const scope = vi.hoisted(() => ({ current: true }));
vi.mock("@multica/core/issues/mutations", () => ({
  usePrepareIssueDraft: () => ({ mutateAsync: prepare, reset: vi.fn() }),
}));
vi.mock("@multica/core/issues/stores/quick-create-store", () => ({
  captureQuickCreateScope: () => ({ userId: "u1", workspaceId: "ws" }),
  isQuickCreateScopeCurrent: () => scope.current,
}));
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/api")>(),
  api: { getSessionScope: () => "example" },
}));

const result = { title: "Build *report*", description: "Preserve **formatting**",
  criteria: [{ text: "Verify [reports]", source: "reports" }] };
const original = "Build reports";
function Fixture({ keyId = "one" }: { keyId?: string }) {
  const review = useIssueDraftWorkspace("ws", "agent", keyId, close);
  return <>
    {review.active ? <>
      <button onClick={review.back}>Back</button>
      {review.body({ disabled: false })}
      <button disabled={!review.ready} onClick={() => { if (review.valid()) review.accepted(); }}>Submit</button>
      <output data-testid="payload">{review.prompt}</output>
    </> : review.action(() => review.start({ text: useIssueDraftStore.getState().draft.agent.prompt }))}
    {review.takeover && <button onClick={() => review.takeover?.update({ assigneeType: undefined, assigneeId: undefined, labelIds: ["new"] })}>Unassign</button>}
    <output data-testid="assignee">{review.takeover?.fields.assigneeId ?? "none"}</output>
    <button onClick={() => review.beforeSubmit ? review.beforeSubmit(sendOriginal) : sendOriginal()}>Direct</button>
    <button onClick={review.close}>Close</button>
    {review.confirmation}
  </>;
}

function setup(keyId?: string) {
  return <I18nProvider locale="en" resources={{ en: { modals: enModals } }}>
    <Fixture keyId={keyId} />
  </I18nProvider>;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  scope.current = true;
  close.mockReset();
  sendOriginal.mockReset();
  prepare.mockReset().mockResolvedValue(result);
  const store = useIssueDraftStore.getState();
  store.clearDraft();
  store.setManual({ title: "Other", description: "Separate draft" });
  store.setAgent({ prompt: original });
});

it("prepares without writing, keeps edits across takeover and back, and consumes only the source draft", async () => {
  render(setup());
  click("Prepare draft");
  await screen.findByText("Build *report*");
  expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
    mode: "agent",
    text: original,
    signal: expect.any(AbortSignal),
    onTitle: expect.any(Function),
    onDescription: expect.any(Function),
    onCriterion: expect.any(Function),
  }));
  expect(screen.getByTestId("payload").textContent).toBe("Build \\*report\\*\n\nPreserve **formatting**\n\n- [ ] Verify \\[reports\\]");
  click("Edit manually");
  fireEvent.change(screen.getByLabelText("Draft title"), { target: { value: "Reviewed" } });
  expect(useIssueDraftStore.getState().draft.manual.title).toBe("Other");
  click("Back");
  click("Prepare draft");
  expect(screen.getByLabelText("Draft title")).toHaveValue("Reviewed");
  expect(prepare).toHaveBeenCalledTimes(1);
  click("Back to agent");
  expect(screen.getByTestId("payload").textContent).toContain("Reviewed");
  click("Submit");
  expect(useIssueDraftStore.getState().draft.agent.prompt).toBe("");
  expect(useIssueDraftStore.getState().draft.manual.description).toBe("Separate draft");
  expect(screen.getByText("Prepare draft")).toBeVisible();
});

it("aborts on cancel and ignores a superseded result", async () => {
  let resolve!: (draft: typeof result) => void;
  prepare.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  render(setup());
  click("Prepare draft");
  expect(screen.getByText("Submit")).toBeDisabled();
  click("Cancel");
  expect(prepare.mock.calls[0]![0].signal.aborted).toBe(true);
  click("Prepare draft");
  await screen.findByText("Build *report*");
  await act(async () => resolve({ ...result, title: "Late" }));
  expect(screen.queryByText("Late")).not.toBeInTheDocument();
});

it("keeps the source on failure, allows retry and prevents stale submission", async () => {
  prepare.mockRejectedValueOnce(new Error("upstream private data"));
  render(setup());
  click("Prepare draft");
  expect(await screen.findByRole("alert")).not.toHaveTextContent("private");
  expect(screen.getByText("Submit")).toBeDisabled();
  click("Try again");
  await screen.findByText("Build *report*");
  act(() => useIssueDraftStore.getState().setAgent({ prompt: "New work" }));
  click("Submit");
  expect(useIssueDraftStore.getState().draft.agent.prompt).toBe("New work");
  expect(screen.getByText("Submit")).toBeDisabled();
});

it("does not let a response outlive its caller or source context", async () => {
  let resolve!: (draft: typeof result) => void;
  prepare.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const view = render(setup());
  click("Prepare draft");
  scope.current = false;
  await act(async () => resolve(result));
  expect(screen.queryByText("Build *report*")).not.toBeInTheDocument();
  view.rerender(setup("two"));
  await waitFor(() => expect(screen.getByText("Prepare draft")).toBeVisible());
});

it("protects edited copies against closing or regeneration and keeps a valid copy when declined", async () => {
  render(setup());
  click("Prepare draft");
  await screen.findByText("Build *report*");
  click("Edit manually");
  fireEvent.change(screen.getByLabelText("Draft title"), { target: { value: "Edited" } });
  click("Regenerate");
  expect(prepare).toHaveBeenCalledTimes(1);
  click("Keep editing");
  expect(screen.getByLabelText("Draft title")).toHaveValue("Edited");
  click("Close");
  expect(close).not.toHaveBeenCalled();
  click("Discard changes");
  expect(close).toHaveBeenCalledOnce();
});

it("keeps an explicit unassignment across takeovers without changing an independent manual form", async () => {
  useIssueDraftStore.getState().setAgent({ actorId: "agent-1", actorType: "agent" });
  render(setup());
  click("Prepare draft");
  await screen.findByText("Build *report*");
  click("Edit manually");
  expect(screen.getByTestId("assignee")).toHaveTextContent("agent-1");
  click("Unassign");
  click("Back to agent");
  click("Edit manually");
  expect(screen.getByTestId("assignee")).toHaveTextContent("none");
  expect(useIssueDraftStore.getState().draft.manual.labelIds).toEqual([]);
});

it("resolves hidden review edits before ordinary submission, never after a successful create", async () => {
  render(setup());
  click("Prepare draft");
  await screen.findByText("Build *report*");
  click("Edit manually");
  fireEvent.change(screen.getByLabelText("Draft title"), { target: { value: "Edited" } });
  click("Back");
  click("Direct");
  expect(sendOriginal).not.toHaveBeenCalled();
  click("Discard edits and submit");
  expect(sendOriginal).toHaveBeenCalledOnce();
  click("Close");
  expect(close).toHaveBeenCalledOnce();
});

it("retains the edited version if a replacement for a different source fails", async () => {
  render(setup());
  click("Prepare draft");
  await screen.findByText("Build *report*");
  click("Edit manually");
  fireEvent.change(screen.getByLabelText("Draft title"), { target: { value: "Keep this edit" } });
  click("Back");
  act(() => useIssueDraftStore.getState().setAgent({ prompt: "New source" }));
  prepare.mockRejectedValueOnce(new Error("failed"));
  click("Prepare draft");
  click("Replace draft");
  await screen.findByRole("alert");
  click("Back");
  act(() => useIssueDraftStore.getState().setAgent({ prompt: original }));
  click("Prepare draft");
  expect(screen.getByLabelText("Draft title")).toHaveValue("Keep this edit");
});
