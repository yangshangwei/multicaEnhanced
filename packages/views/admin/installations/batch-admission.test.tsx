import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AdminControlDraftError, AdminControlUncertainError, parseAdminInstallationList,
  type AdminControlInput, type AdminInstallation,
} from "@multica/core/admin";
import { ApiError } from "@multica/core/api";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminInstallationsPage } from "./installations-page";

const state = vi.hoisted(() => ({
  actor: "", role: "", allowed: true, supported: true as boolean | undefined, stale: false, rows: [] as AdminInstallation[],
  refresh: vi.fn(), post: vi.fn(), reset: vi.fn(), pending: vi.fn(),
}));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  adminApiScope: () => "session",
  useAdminAccess: () => ({ status: "ready", identity: { role: state.role, organizationId: id(70), userId: state.actor,
    allowedActions: state.allowed ? ["installations.admission"] : [] } }),
  useAdminInstallations: () => ({ data: list(), isError: state.stale, refetch: state.refresh }),
  useAdminControlMutation: () => ({ mutateAsync: state.post, reset: state.reset }),
  hasPendingAdminControl: state.pending,
}));

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const at = "2027-01-01T12:00:00Z";
function installation(n: number, version = "1", stopped = false) {
  return parseAdminInstallationList({ scope: id(70), as_of: at, items: [{
    id: id(n), display_name: n === 3 ? "" : "Station", groups: ["Quality", "East"],
    organization_id: id(70), deployment_id: id(71), runtime_count: 0, binding_count: 0, created_at: at, updated_at: at,
    lifecycle: "active", admission: stopped ? "stopped" : "accepting", admission_version: version,
    allowed_actions: [stopped ? "resume_admission" : "stop_admission"],
    daemon_reachability: {}, client_activity: {}, execution_readiness: {},
  }] })!.items[0]!;
}
function list(items = state.rows) {
  return { scope: id(70), asOf: at, requestedAt: Date.now(), items, batchAdmissionSupported: state.supported };
}
function page(search = "group=Quality") {
  return <I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{ pathname: "/admin/installations", searchParams: new URLSearchParams(search), hash: "",
      push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      <AdminInstallationsPage />
    </NavigationProvider>
  </I18nProvider>;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const receipt = (n: number, resultCode = "admission_stopped") => ({
  id: id(100 + n), targetId: id(n), state: resultCode.endsWith("_conflict") ? "failed" : "succeeded", resultCode,
});
function review(count = 2, resume = false) {
  fireEvent.click(button(resume ? "Batch resume" : "Batch stop"));
  for (let n = 1; n <= count; n++) fireEvent.click(screen.getByRole("checkbox", { name: "Select installation " + id(n) }));
  fireEvent.click(button(`Review ${count} selected`));
}
function confirm() {
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  Planned maintenance  " } });
  fireEvent.click(screen.getByRole("checkbox", { name: /^I reviewed all/ }));
  fireEvent.click(button(/^Confirm (stop|resume)/));
}
beforeEach(() => {
  vi.resetAllMocks();
  state.actor = id(72); state.allowed = state.supported = true; state.role = "ops_admin"; state.stale = false;
  state.rows = [installation(1), installation(2), installation(3)];
  state.refresh.mockImplementation(async () => ({ data: list() }));
  state.post.mockImplementation(async ({ id: target }: AdminControlInput) => receipt(state.rows.findIndex(row => row.id === target) + 1));
});
afterEach(() => onlineManager.setOnline(true));

it("requires a supported list, a permitted role and action, then limits selection to ten eligible targets on this page", () => {
  state.supported = false;
  const view = render(page());
  const start = () => screen.queryByRole("button", { name: "Batch stop" });
  expect(start()).toBeNull();
  state.supported = true; state.role = "on_call"; view.rerender(page());
  expect(start()).toBeNull();
  state.role = "super_admin"; state.allowed = false; view.rerender(page());
  expect(start()).toBeNull();
  state.allowed = true;
  state.rows = [...Array.from({ length: 11 }, (_, i) => installation(i + 1)), installation(12, "4", true),
    { ...installation(13), lifecycle: "retired" }, { ...installation(14), allowedActions: [] },
    { ...installation(15), groups: ["Quality assurance"] }, installation(16, "9223372036854775807")];
  view.rerender(page());
  fireEvent.click(button("Batch stop"));
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(11);
  boxes.slice(0, 10).forEach(box => fireEvent.click(box));
  expect(boxes[10]).toHaveAttribute("aria-disabled", "true");
  expect(button("Review 10 selected")).toBeEnabled();
  view.rerender(page("group=Quality&cursor=next"));
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  expect(state.post).not.toHaveBeenCalled();
});

it("shows the actual direction, identifiers, group and exact versions, requiring an explicit review and a valid reason", async () => {
  const version = "9007199254740995";
  state.rows = [installation(1, version, true)];
  state.post.mockResolvedValueOnce(receipt(1, "admission_accepting"));
  render(page());
  review(1, true);
  const preview = screen.getByRole("region", { name: "Review selected installations" });
  expect(preview).toHaveTextContent(id(1));
  expect(preview).toHaveTextContent(version);
  expect(preview).toHaveTextContent("Quality");
  expect(button("Confirm resume (1)")).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /^I reviewed all/ }));
  const input = screen.getByLabelText("Reason");
  fireEvent.change(input, { target: { value: "中".repeat(334) } });
  fireEvent.click(button("Confirm resume (1)"));
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(state.post).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "  Verified  " } });
  const submit = button("Confirm resume (1)");
  fireEvent.click(submit); fireEvent.click(submit);
  await screen.findByRole("link", { name: "Open receipt" });
  expect(state.post).toHaveBeenCalledExactlyOnceWith({
    action: "batch_admission", key: expect.any(String), id: id(1),
    body: { admission: "accepting", expectedAdmissionVersion: version, reason: "Verified", batchItem: { actorId: id(72), group: "Quality" } },
  });
});

it("retains all receipts, rechecks only the failed installation and appends its newly confirmed retry", async () => {
  state.post.mockResolvedValueOnce(receipt(1)).mockResolvedValueOnce(receipt(2, "admission_version_conflict"))
    .mockResolvedValueOnce(receipt(3)).mockResolvedValueOnce({ ...receipt(2), id: id(202) });
  const view = render(page());
  review(3); confirm();
  await waitFor(() => expect(screen.getAllByRole("link", { name: "Open receipt" })).toHaveLength(3));
  expect(state.post.mock.calls.map(([input]) => input.id)).toEqual([id(1), id(2), id(3)]);
  state.rows = [installation(2, "3"), installation(4)];
  view.rerender(page());
  fireEvent.click(button("Review failed installations"));
  const preview = await screen.findByRole("region", { name: "Review selected installations" });
  expect(within(preview).getAllByRole("listitem")).toHaveLength(1);
  expect(preview).toHaveTextContent(id(2));
  expect(button("Confirm stop (1)")).toBeDisabled();
  expect(screen.getByLabelText("Reason")).toHaveValue("");
  expect(state.post).toHaveBeenCalledTimes(3);
  confirm();
  await waitFor(() => expect(screen.getAllByRole("link", { name: "Open receipt" })).toHaveLength(4));
  expect(state.post).toHaveBeenCalledTimes(4);
  expect(state.post.mock.calls[3]![0]).toMatchObject({ id: id(2), body: { expectedAdmissionVersion: "3", admission: "stopped" } });
  expect(new Set(state.post.mock.calls.map(([input]) => input.key)).size).toBe(4);
  expect(screen.queryByRole("button", { name: "Review failed installations" })).toBeNull();
  state.rows = [];
  view.rerender(page());
  expect(screen.getByText("No installations found")).toBeVisible();
  state.stale = true;
  view.rerender(page());
  expect(screen.getAllByRole("link", { name: "Open receipt" })).toHaveLength(4);
  expect(screen.getAllByRole("link", { name: "Open receipt" })[1]).toHaveAttribute("href", expect.stringContaining("/admin/operations/" + id(102)));
});

it("excludes completed, out-of-group and unresolved targets on the latest read and never reuses a previous failure after an unknown retry", async () => {
  state.rows.push(installation(4));
  state.post.mockImplementation(async ({ id: target }: AdminControlInput) => receipt(state.rows.findIndex(row => row.id === target) + 1, "admission_version_conflict"));
  const view = render(page());
  review(4); confirm();
  await waitFor(() => expect(state.post).toHaveBeenCalledTimes(4));
  state.rows = [installation(1, "2", true), { ...installation(2, "3"), groups: ["Different"] }, installation(3, "3"), installation(4, "3")];
  state.pending.mockImplementation((_scope, target) => target === id(3));
  view.rerender(page());
  fireEvent.click(button("Review failed installations"));
  const preview = await screen.findByRole("region", { name: "Review selected installations" });
  expect(within(preview).getAllByRole("listitem")).toHaveLength(1);
  expect(preview).toHaveTextContent(id(4));
  state.post.mockRejectedValueOnce(new AdminControlUncertainError("original"));
  confirm();
  await screen.findByText(/The outcome is uncertain/);
  expect(state.post).toHaveBeenCalledTimes(5);
  expect(state.post.mock.calls.at(-1)![0].id).toBe(id(4));
  expect(screen.getAllByRole("link", { name: "Open receipt" })).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Review failed installations" })).toBeNull();
});

it.each(["changed", "interrupted", "unsupported", "deployment", "removed"])("sends nothing if the confirmation read is %s", async reason => {
  const fresh = list();
  if (reason === "changed") fresh.items = [installation(1), installation(2, "2")];
  if (reason === "unsupported") fresh.batchAdmissionSupported = false;
  if (reason === "deployment") fresh.items = [installation(1), { ...installation(2), deploymentId: id(98) }];
  if (reason === "removed") fresh.items = [installation(1)];
  state.refresh.mockResolvedValueOnce({ data: reason === "interrupted" ? { ...fresh, requestedAt: null } : fresh });
  render(page());
  review(); confirm();
  expect(await screen.findByText(/Recheck the selection/)).toBeVisible();
  expect(state.post).not.toHaveBeenCalled();
});

it.each(["role", "actor", "filters", "stop", "offline", "stale", "target"])("blocks subsequent requests after %s even when a late receipt arrives", async interruption => {
  let finish!: (value: unknown) => void;
  state.post.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(page());
  review(); confirm();
  await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
  if (interruption === "role") state.role = "on_call";
  if (interruption === "actor") state.actor = id(91);
  if (interruption === "stop") fireEvent.click(button("Stop remaining requests"));
  if (interruption === "stale") state.stale = true;
  if (interruption === "offline") act(() => { onlineManager.setOnline(false); onlineManager.setOnline(true); });
  if (interruption === "target") state.rows = [installation(1), installation(2, "3")];
  view.rerender(page(interruption === "filters" ? "group=East" : "group=Quality"));
  await act(async () => finish(receipt(1)));
  expect(state.post).toHaveBeenCalledTimes(1);
  if (["role", "actor", "filters"].includes(interruption)) expect(screen.queryByText("Batch results")).toBeNull();
  else expect(screen.getByText("Not submitted")).toBeVisible();
});

it.each([new AdminControlDraftError(), new AdminControlUncertainError("original"), new ApiError("Rejected", 400, "Bad request")])("does not retry or submit further targets after %s", async error => {
  state.post.mockRejectedValueOnce(error);
  render(page());
  review(); confirm();
  expect(await screen.findByRole("link", { name: "Check this installation" })).toHaveAttribute("href", expect.stringContaining("/admin/installations/" + id(1)));
  expect(screen.getByText("Not submitted")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review failed installations" })).toBeNull();
  expect(state.post).toHaveBeenCalledTimes(1);
});

it("keeps original receipts on an older replica or a stale read, without continuing or offering a new request", async () => {
  let finish!: (value: unknown) => void;
  state.post.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(page());
  review(); confirm();
  await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
  state.rows = [installation(1, "3"), installation(2)];
  state.supported = undefined;
  view.rerender(page());
  await act(async () => finish(receipt(1, "admission_version_conflict")));
  expect(state.post).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Not submitted")).toBeVisible();
  expect(screen.getByRole("link", { name: "Open receipt" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review failed installations" })).toBeNull();
  state.stale = true;
  view.rerender(page());
  expect(screen.getByRole("link", { name: "Open receipt" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Review failed installations" })).toBeNull();
  state.stale = false;
  state.supported = false;
  view.rerender(page());
  expect(screen.queryByRole("link", { name: "Open receipt" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Batch stop" })).toBeNull();
});

it.each(["Batch resume", "Batch stop", "Apply filters"])("returns focus to %s after closing the results", async destination => {
  state.rows = [installation(1, "2", true)];
  state.post.mockResolvedValueOnce(receipt(1, "admission_accepting"));
  const view = render(page());
  review(1, true); confirm();
  await screen.findByRole("link", { name: "Open receipt" });
  expect(screen.queryByText(/A stop receipt alone/)).toBeNull();
  if (destination !== "Batch resume") state.rows = destination === "Batch stop" ? [installation(1, "3")] : [];
  view.rerender(page());
  fireEvent.click(button("Close"));
  await waitFor(() => expect(button(destination)).toHaveFocus());
});
