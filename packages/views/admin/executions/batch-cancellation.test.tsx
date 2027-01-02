import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AdminControlDraftError, AdminControlUncertainError, parseAdminExecution, type AdminControlInput } from "@multica/core/admin";
import { ApiError } from "@multica/core/api";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminExecutionListPage } from "./execution-list";

const state = vi.hoisted(() => ({
  role: "ops_admin", allowed: true, actor: "actor", stale: false,
  rows: [] as NonNullable<ReturnType<typeof parseAdminExecution>>[],
  post: vi.fn(), refresh: vi.fn(), reset: vi.fn(),
}));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  adminApiScope: () => "session",
  useAdminAccess: () => ({ status: "ready", identity: { role: state.role, organizationId: "org", userId: state.actor, allowedActions: state.allowed ? ["tasks.cancel"] : [] } }),
  useAdminExecutions: () => ({ isPending: false, isError: state.stale, refetch: state.refresh,
    data: { scope: "org", items: state.rows, asOf: "2026-10-01T00:00:00Z" } }),
  useAdminControlMutation: () => ({ mutateAsync: state.post, reset: state.reset }),
}));
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
function execution(n: number, version = "2") {
  const dispatch = "2026-10-01T00:00:00.123456Z";
  return parseAdminExecution({
    id: id(n), workspace_id: id(101), agent_id: id(102), runtime_id: id(103), issue_id: id(104),
    workspace_name: "QA", issue_identifier: "QA-" + n, title: "HIDDEN", content_access: false,
    source: "issue", attempt: n, status: "running", created_at: dispatch, dispatched_at: dispatch,
    state_version: version, allowed_actions: ["cancel"], execution_fence: { target_version: version, dispatched_at: dispatch, runtime_id: id(103) },
  })!;
}
function page(query = "") {
  return <I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{ pathname: "/admin/tasks", searchParams: new URLSearchParams(query), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      <AdminExecutionListPage />
    </NavigationProvider>
  </I18nProvider>;
}
const receipt = (targetId: string) => ({
  id: "op-" + targetId, organizationId: "org", actorId: "actor", targetId, kind: "task.cancel", targetKind: "task",
  state: "applied", resultCode: "awaiting_daemon_confirmation", confirmation: "pending", reconciliationState: "pending",
});
const button = (name: RegExp) => screen.getByRole("button", { name });
function selectPair() {
  fireEvent.click(button(/^Batch cancel$/));
  const checks = screen.getAllByRole("checkbox");
  fireEvent.click(checks[0]!);
  fireEvent.click(checks[1]!);
  fireEvent.click(button(/^Review 2/));
}
function confirm() {
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  Quality incident  " } });
  fireEvent.click(screen.getByRole("checkbox", { name: /reviewed/i }));
  fireEvent.click(button(/^Confirm cancellation/));
}
beforeEach(() => {
  vi.resetAllMocks();
  state.actor = "actor"; state.role = "ops_admin"; state.allowed = true; state.stale = false;
  state.rows = [execution(1), execution(2)];
  state.refresh.mockImplementation(async () => ({ data: { scope: "org", items: state.rows } }));
  state.post.mockImplementation(async (input: AdminControlInput) => receipt(input.id));
});
it("requires the role, identity action and a current cancellable fence, limiting selection to ten", () => {
  state.role = "on_call";
  const view = render(page());
  expect(screen.queryByRole("button", { name: "Batch cancel" })).toBeNull();
  state.role = "super_admin"; state.allowed = false; view.rerender(page());
  expect(screen.queryByRole("button", { name: "Batch cancel" })).toBeNull();
  state.allowed = true;
  state.rows = [...Array.from({ length: 11 }, (_, i) => execution(i + 1)),
    { ...execution(12), status: "completed" }, { ...execution(13), executionFence: null }, { ...execution(14), allowedActions: [] }];
  view.rerender(page());
  fireEvent.click(button(/^Batch cancel$/));
  const checks = screen.getAllByRole("checkbox");
  expect(checks).toHaveLength(11);
  checks.slice(0, 10).forEach(check => fireEvent.click(check));
  expect(checks[10]).toHaveAttribute("aria-disabled", "true");
  expect(button(/^Review 10/)).toBeEnabled();
  expect(state.post).not.toHaveBeenCalled();
});
it("freezes the preview, requires explicit review and a valid reason, then sends one original-key request at a time", async () => {
  let resolve!: (value: unknown) => void;
  state.post.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  render(page());
  selectPair();
  expect(screen.getAllByText("2026-10-01T00:00:00.123456Z")).toHaveLength(2);
  expect(screen.queryByText("HIDDEN")).toBeNull();
  expect(button(/^Confirm cancellation/)).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /reviewed/i }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "中".repeat(334) } });
  fireEvent.click(button(/^Confirm cancellation/));
  expect(screen.getByLabelText("Reason")).toHaveAttribute("aria-invalid", "true");
  expect(state.post).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  Quality incident  " } });
  fireEvent.click(button(/^Confirm cancellation/));
  await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
  expect(state.post).toHaveBeenCalledWith({ action: "cancel", id: id(1), key: expect.any(String), body: { reason: "Quality incident", expectedExecutionFence: execution(1).executionFence } });
  await act(async () => resolve(receipt(id(1))));
  await waitFor(() => expect(screen.getAllByText(/Awaiting daemon confirmation/)).toHaveLength(2));
  expect(state.post).toHaveBeenCalledTimes(2);
  expect(state.post.mock.calls[1]![0].id).toBe(id(2));
  expect(state.post.mock.calls[1]![0].key).not.toBe(state.post.mock.calls[0]![0].key);
  expect(screen.getAllByRole("link", { name: "Open receipt" })).toHaveLength(2);
});
it("rechecks the current page before dispatch and rejects changed targets", async () => {
  state.refresh.mockResolvedValueOnce({ data: { scope: "org", items: [execution(1), execution(2, "3")] } });
  render(page());
  selectPair(); confirm();
  expect(await screen.findByText(/Recheck the selection/)).toBeVisible();
  expect(state.post).not.toHaveBeenCalled();
});
it.each(["revoked", "navigation", "session", "stale", "changed", "stop"])("does not send the remaining requests after %s", async reason => {
  let resolve!: (value: unknown) => void;
  state.post.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const view = render(page());
  selectPair(); confirm();
  await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
  if (reason === "revoked") state.role = "on_call";
  if (reason === "session") state.actor = "other";
  if (reason === "stale") state.stale = true;
  if (reason === "changed") state.rows = [execution(1), execution(2, "3")];
  if (reason === "stop") fireEvent.click(button(/^Stop remaining/));
  view.rerender(page(reason === "navigation" ? "cursor=next" : ""));
  await act(async () => resolve(receipt(id(1))));
  expect(state.post).toHaveBeenCalledTimes(1);
});
it.each([new AdminControlDraftError(), new AdminControlUncertainError("original"), new ApiError("Forbidden", 403, "Forbidden")])("stops the batch on %s and keeps a route to the affected task", async error => {
  state.post.mockRejectedValueOnce(error);
  render(page());
  selectPair(); confirm();
  expect(await screen.findByText("Not submitted")).toBeVisible();
  expect(state.post).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: "Check this execution" }).getAttribute("href")).toMatch(new RegExp("^/admin/tasks/" + id(1)));
});
