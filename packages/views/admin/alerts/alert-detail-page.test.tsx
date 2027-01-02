import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ApiError } from "@multica/core/api";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminAlertDetailPage } from "./alert-detail-page";
const state = vi.hoisted(() => ({ error: null as Error | null, version: "1", submit: vi.fn(), role: "platform_observer", status: "open", rule: "queue_timeout", overrides: {} as Record<string, unknown> }));
vi.mock("@multica/core/admin", async original => ({ ...await original<typeof import("@multica/core/admin")>(),
  useAdminObservationScope: () => ({ scope: { apiScope: "scope", userId: "actor", organizationId: "org" }, identity: { role: state.role }, enabled: true }),
  useAdminControlDraft: () => ({ loading: false, error: false, draft: null, reload: vi.fn() }),
  useAdminControlMutation: () => ({ mutateAsync: state.submit, isPending: false, reset: vi.fn() }),
  useAdminControlLookup: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useAdminOperation: (_scope: unknown, _id: string, initialData: unknown) => ({ data: initialData, isError: false, isFetching: false, refetch: vi.fn() }),
  useAdminAlert: () => ({ isPending: false, isError: !!state.error, error: state.error, refetch: vi.fn(), data: { id: "alert", organizationId: "org", rule: state.rule, status: state.status, severity: "warning", subjectKind: "task", subjectId: "task", firstSeenAt: "2026-10-01T00:00:00Z", lastSeenAt: "2026-10-02T00:00:00Z", occurrenceCount: 1, version: state.version, subjectName: "OPS-5", subjectWorkspaceName: "Ops", allowedActions: ["acknowledge", "assign", "close"], assigneeId: null, acknowledgedAt: null, resolvedAt: null, closedAt: null, conditionActive: true, resolutionCode: null, relatedTaskId: null, ...state.overrides } }),
}));
function content(search = "") { return <I18nProvider locale="en" resources={{ en: { admin: en } }}><NavigationProvider value={{ pathname: "/admin/alerts/alert", searchParams: new URLSearchParams(search), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}><AdminAlertDetailPage id="alert" /></NavigationProvider></I18nProvider>; }
function mount(search = "") { return render(content(search)); }
beforeEach(() => { vi.resetAllMocks(); state.error = null; state.version = "1"; state.role = "platform_observer"; state.status = "open"; state.rule = "queue_timeout"; state.overrides = {}; });
it("keeps the filtered alert list and display zone during investigation", () => {
  mount(new URLSearchParams({ timezone: "Asia/Shanghai", return_to: "/admin/alerts?status=open&rule=queue_timeout" }).toString());
  expect(screen.getByRole("link", { name: "Back to alerts" })).toHaveAttribute("href", "/admin/alerts?status=open&rule=queue_timeout");
  expect(screen.getByRole("link", { name: /OPS-5/ })).toHaveAttribute("href", expect.stringContaining("timezone=Asia%2FShanghai"));
});
it("shows condition and acknowledgement separately without observer write controls", () => {
  mount();
  expect(screen.getByText("Still active")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Acknowledge alert" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Assign administrator" })).not.toBeInTheDocument();
});
it("keeps an unresolved queue alert open even when allowed actions drift", () => {
  state.role = "super_admin"; mount();
  expect(screen.getByRole("button", { name: "Acknowledge alert" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Close alert" })).not.toBeInTheDocument();
});
it("shows a closed failed execution as a historical fact, not an active live condition", () => {
  state.rule = "execution_failed"; state.status = "closed"; mount();
  expect(screen.getByText("Recorded failure")).toBeInTheDocument();
  expect(screen.getByText("Closing this alert records its handling; it does not change the failed execution.")).toBeInTheDocument();
  expect(screen.queryByText("Still active")).not.toBeInTheDocument();
  expect(screen.queryByText("Recovered", { exact: true })).not.toBeInTheDocument();
});

it("keeps confirmation mounted on 503 and refuses a new write until the changed object is reviewed", () => {
  state.role = "super_admin";
  const view = mount();
  fireEvent.click(screen.getByRole("button", { name: en.alerts.acknowledge }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Investigating" } });
  state.error = new ApiError("Outage", 503, "Unavailable");
  view.rerender(content());
  expect(screen.getByLabelText("Reason")).toHaveValue("Investigating");
  expect(screen.getByRole("button", { name: en.operations.confirm })).toBeDisabled();
  state.error = null;
  state.version = "2";
  view.rerender(content());
  expect(screen.getByRole("button", { name: en.operations.confirm })).toBeDisabled();
  expect(screen.getByText(en.operations.conflict)).toBeVisible();
  expect(state.submit).not.toHaveBeenCalled();
});
it("keeps a known alert receipt when the related detail refresh fails", async () => {
  state.role = "super_admin";
  const view = mount();
  state.submit.mockResolvedValueOnce({ id: "operation", targetId: "alert", kind: "alert.acknowledge", state: "succeeded", confirmation: "not_required", reconciliationState: "complete", resultCode: "alert_acknowledged" });
  fireEvent.click(screen.getByRole("button", { name: en.alerts.acknowledge }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Investigating" } });
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  await screen.findByText(en.alerts.results.alert_acknowledged);
  state.error = new ApiError("Outage", 503, "Unavailable");
  view.rerender(content());
  expect(screen.getByText(en.alerts.results.alert_acknowledged)).toBeVisible();
  expect(state.submit).toHaveBeenCalledOnce();
});

it.each(["ops_admin", "on_call"])("shows only applicable alert controls to %s", role => {
  state.role = role;
  mount();
  expect(screen.getByRole("button", { name: en.alerts.acknowledge })).toBeEnabled();
  expect(screen.getByRole("button", { name: en.alerts.assign })).toBeEnabled();
  expect(screen.queryByRole("button", { name: en.alerts.close })).not.toBeInTheDocument();
});

it("labels the filtered operations inbox as the return destination", () => {
  const params = new URLSearchParams({ return_to: "/admin/operations?category=overdue&cursor=page2" });
  mount(params.toString());
  expect(screen.getByRole("link", { name: en.operationInbox.back })).toHaveAttribute("href", params.get("return_to"));
});

it("links the agent and all three original attempts, then shows the successful execution separately", () => {
  state.rule = "consecutive_failures";
  state.role = "on_call";
  state.overrides = { subjectKind: "agent", subjectId: "agent-id", subjectName: "Helper", failureTaskIds: ["new", "middle", "old"] };
  const view = mount("timezone=Asia%2FShanghai");
  expect(screen.getByRole("heading", { name: "Consecutive failures" })).toBeVisible();
  const subject = screen.getByRole("link", { name: "Agent · Helper · Ops" });
  expect(subject).toHaveAttribute("href", "/admin/tasks?agent_id=agent-id&time_basis=finished&timezone=Asia%2FShanghai");
  expect(screen.getAllByRole("link", { name: /Failed execution [123]/ }).map(a => a.getAttribute("href")?.split("?")[0]))
    .toEqual(["/admin/tasks/new", "/admin/tasks/middle", "/admin/tasks/old"]);
  expect(screen.queryByRole("button", { name: en.alerts.close })).toBeNull();
  state.status = "resolved";
  state.overrides = { ...state.overrides, resolutionCode: "agent_succeeded", relatedTaskId: "success", conditionActive: false };
  view.rerender(content());
  expect(screen.getByRole("link", { name: "View successful execution" })).toHaveAttribute("href", "/admin/tasks/success");
  expect(screen.queryByText(en.alerts.linkedRetry)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: en.alerts.close }));
  expect(screen.queryByRole("combobox", { name: en.alerts.resolution })).toBeNull();
  expect(screen.getByText(en.alerts.closeRecoveredNotice)).toBeVisible();
});

it("opens agent details only while the server confirms a current directory entry", () => {
  state.rule = "consecutive_failures";
  state.overrides = { subjectKind: "agent", subjectId: "agent-id" };
  const view = mount();
  const link = () => screen.queryByRole("link", { name: "View agent details" });
  expect(link()).toBeNull();
  state.overrides.agentDetailAvailable = true;
  view.rerender(content("timezone=Asia%2FShanghai"));
  expect(link()).toHaveAttribute("href", "/admin/agents/agent-id?timezone=Asia%2FShanghai");
  state.error = new ApiError("Outage", 503, "Unavailable");
  view.rerender(content());
  expect(link()).toBeNull();
});

it("links a prolonged outage to its terminal and keeps the opening heartbeat separate from later scans", () => {
  state.rule = "installation_offline";
  state.overrides = { subjectKind: "installation", subjectId: "device", subjectName: "Runner 5",
    evidence: { rule: state.rule, lastSeenAt: "2026-09-30T23:25:00Z", offlineMinutes: 30 } };
  mount();
  expect(screen.getByRole("link", { name: /Runner 5/ })).toHaveAttribute("href", "/admin/installations/device");
  expect(screen.getByText("35 min")).toBeVisible();
  expect(screen.getByText("30 min")).toBeVisible();
});

it("keeps failure rate drilldown on the exact trigger interval and excludes an empty baseline", () => {
  state.rule = "failure_rate";
  const evidence = { rule: state.rule, total: 25, failed: 10, previousTotal: 0, previousFailed: 0, affectedWorkspaces: 3,
    topFailureCode: "PRIVATE_DIAGNOSTIC", windowFrom: "2026-09-30T23:45:00Z", windowTo: "2026-10-01T00:00:00Z" };
  state.overrides = { subjectKind: "organization", subjectId: "org", subjectName: null, subjectWorkspaceName: null, evidence };
  const view = mount();
  expect(screen.getByText("40% (10/25)")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "First critical window" })).toBeNull();
  expect(screen.getByText(en.observability.noSamples)).toBeVisible();
  expect(screen.queryByText(evidence.topFailureCode)).toBeNull();
  const link = screen.getByRole("link", { name: "View failed executions" });
  const params = new URL(link.getAttribute("href")!, "https://admin.invalid").searchParams;
  expect(Object.fromEntries(params)).toMatchObject({ status: "failed", time_basis: "finished", time_from: evidence.windowFrom, time_to: evidence.windowTo });
  state.overrides = { ...state.overrides, evidence: { ...evidence, previousTotal: 2, previousFailed: 1 } };
  view.rerender(content());
  expect(screen.getByText("Too few samples (1/2)")).toBeVisible();
  state.overrides = { ...state.overrides, evidence: null };
  view.rerender(content());
  expect(screen.queryByRole("link", { name: "View failed executions" })).toBeNull();
  expect(screen.queryByRole("link", { name: /Organization/ })).toBeNull();
});

it("drills into the warning and first critical windows independently after a promotion", () => {
  state.rule = "failure_rate";
  const criticalWindow = { total: 20, failed: 8, windowFrom: "2026-09-30T23:45:15Z", windowTo: "2026-10-01T00:00:15Z" };
  const evidence = { rule: state.rule, total: 25, failed: 5, previousTotal: 20, previousFailed: 1, affectedWorkspaces: 3,
    topFailureCode: "unknown", windowFrom: "2026-09-30T23:45:00Z", windowTo: "2026-10-01T00:00:00Z", criticalWindow };
  state.overrides = { subjectKind: "organization", subjectId: "org", severity: "critical", evidence };
  mount("timezone=Asia%2FShanghai");
  expect(screen.getByText("20% (5/25)")).toBeVisible();
  expect(screen.getByRole("heading", { name: "First critical window" })).toBeVisible();
  expect(screen.getByText("40% (8/20)")).toBeVisible();
  for (const [name, sample] of [["View failed executions", evidence], ["View failures in the critical window", criticalWindow]] as const) {
    const link = screen.getByRole("link", { name });
    const params = new URL(link.getAttribute("href")!, "https://admin.invalid").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ status: "failed", time_basis: "finished", timezone: "Asia/Shanghai",
      time_from: sample.windowFrom, time_to: sample.windowTo });
  }
});

it("links a capacity alert to all currently queued tasks for the agent", () => {
  state.rule = "capacity_shortage";
  state.overrides = { subjectKind: "agent", subjectId: "busy", subjectName: "Review agent",
    evidence: { rule: state.rule, queued: 4, reason: "concurrency_full", oldestQueuedAt: "2026-09-30T23:25:00Z" } };
  mount("timezone=Asia%2FShanghai");
  expect(screen.getByText("Agent concurrency limit reached")).toBeVisible();
  const link = screen.getByRole("link", { name: "View current queue" });
  const params = new URL(link.getAttribute("href")!, "https://admin.invalid").searchParams;
  expect(Object.fromEntries(params)).toEqual({ agent_id: "busy", status: "queued", state_scope: "current", timezone: "Asia/Shanghai" });
});
