import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import type { AdminSettings, AdminCollaborationGate, AdminControlDraft, AdminControlInput } from "@multica/core/admin";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import zh from "../../locales/zh-Hans/admin.json";
import { AdminSettingsPage } from "./settings-page";

const scope = "11111111-1111-4111-8111-111111111111";
const closed: AdminCollaborationGate = { scope, asOf: "2026-10-27T00:00:00Z", creationEnabled: false, allowedActions: ["open_creation"] };
const state = vi.hoisted(() => ({
  aggregate: undefined as boolean | undefined,
  silences: undefined as AdminSettings["alertSilences"],
  thresholds: undefined as AdminSettings["alertThresholds"], settingsError: false, actions: ["alerts.configure"], settingsRefresh: vi.fn(),
  role: "super_admin", gate: null as AdminCollaborationGate | null | undefined, gateError: false,
  submit: vi.fn(), lookup: vi.fn(), refetch: vi.fn(), draft: null as AdminControlDraft | null,
}));
vi.mock("@multica/core/admin", async original => ({ ...await original<typeof import("@multica/core/admin")>(),
  adminApiScope: () => "scope",
  useAdminAccess: () => ({ status: "ready", identity: { userId: "actor", organizationId: scope, role: state.role, allowedActions: state.actions } }),
  useAdminSettings: () => ({ isPending: false, isError: state.settingsError, error: state.settingsError ? new TypeError("offline") : null, refetch: state.settingsRefresh, data: { scope,
    aggregateNotificationsEnabled: state.aggregate, alertSilences: state.silences, alertThresholds: state.thresholds, asOf: "2026-10-27T00:00:00Z", dataQuality: "complete", configuration: { queueTimeout: { minutes: 11, invalid: false }, runTimeout: { minutes: 60, invalid: true }, authMode: "password", registrationEnabled: false, registrationPolicy: "disabled", managedInstallationsEnabled: true, workspaceCreationEnabled: true, collaborationMemoryMaxBytes: 131072, readOnly: true, source: "deployment" }, retention: { confirmedOperationsDays: 30, alertsDays: 30, auditDays: 90, automaticDeletionEnabled: false, policySource: "configured" }, refreshIntervalsSeconds: { list: 15, detail: 5 } } }),
  useAdminCollaborationGate: () => ({ data: state.gate, isError: state.gateError, refetch: state.refetch }),
  useAdminControlDraft: (_scope: unknown, _id: string, namespace?: string) => ({ loading: false, error: false, draft: state.draft?.scope.namespace === namespace ? state.draft : null, reload: vi.fn() }),
  useAdminControlMutation: () => ({ mutateAsync: state.submit, isPending: false, reset: vi.fn() }),
  useAdminControlLookup: () => ({ mutateAsync: state.lookup, isPending: false, reset: vi.fn() }),
  useAdminOperation: (_scope: unknown, _id: string, initialData: unknown) => ({ data: initialData, isError: false, isFetching: false, refetch: vi.fn() }),
}));
function content(locale: "en" | "zh-Hans" = "en") {
  return (<I18nProvider locale={locale} resources={{ en: { admin: en }, "zh-Hans": { admin: zh } }}><NavigationProvider value={{ pathname: "/admin/settings", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
    <AdminSettingsPage />
  </NavigationProvider></I18nProvider>);
}
function mount(locale: "en" | "zh-Hans" = "en") { return render(content(locale)); }
function section() { return screen.getByRole("region", { name: en.settings.gate.title }); }
const receipt = { id: "operation", organizationId: scope, actorId: "actor", targetId: scope, kind: "collaboration.gate", state: "succeeded" as const, resultCode: "collaboration_creation_opened", confirmation: "not_required" as const, reconciliationState: "complete" as const, rootOperationId: null, version: 2, acceptedAt: null, updatedAt: null, appliedAt: null, confirmedAt: null, ackDeadline: null, targetKind: "collaboration_gate" };
beforeEach(() => { vi.resetAllMocks(); state.role = "super_admin"; state.gate = closed; state.gateError = false; state.draft = null; state.thresholds = undefined; state.silences = undefined; state.settingsError = false; state.actions = ["alerts.configure"]; state.aggregate = undefined; });

it("opens collaboration creation through a reasoned confirmation addressed to this server's scope", async () => {
  state.submit.mockResolvedValueOnce(receipt);
  mount();
  expect(within(section()).getAllByText("Closed")).toHaveLength(1);
  expect(within(section()).queryByText("Standard host execution")).not.toBeInTheDocument();
  fireEvent.click(within(section()).getByRole("button", { name: "Open new collaboration issues" }));
  expect(screen.getByRole("heading", { name: "Open new collaboration issues" })).toBeVisible();
  expect(screen.getByText(en.settings.gate.target)).toBeVisible();
  expect(screen.queryByText(scope)).not.toBeVisible();
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Pilot collaboration" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm operation" }));
  await screen.findByText(en.operations.results.collaboration_creation_opened);
  const input = state.submit.mock.calls[0]?.[0] as AdminControlInput;
  expect(input).toMatchObject({ id: scope, action: "collaboration_gate", body: { action: "open_creation", reason: "Pilot collaboration" } });
  await waitFor(() => expect(state.refetch).toHaveBeenCalled());
});

it("shows state but no controls to an observer", () => {
  state.role = "platform_observer";
  state.gate = { ...closed, allowedActions: [] };
  mount();
  expect(within(section()).getAllByText("Closed")).toHaveLength(1);
  expect(within(section()).queryByRole("button")).not.toBeInTheDocument();
});

it("shows only human creation controls", () => {
  state.gate = { ...closed, creationEnabled: true, allowedActions: ["close_creation"] };
  mount();
  expect(within(section()).getAllByRole("button").map(button => button.textContent)).toEqual(["Close new collaboration issues"]);
  expect(screen.queryByRole("button", { name: "Open AI execution" })).not.toBeInTheDocument();
});

it("keeps the last state and controls when a refresh fails, and omits the section on an older server", () => {
  state.gateError = true;
  const view = mount("zh-Hans");
  const region = screen.getByRole("region", { name: zh.settings.gate.title });
  expect(within(region).getByRole("alert")).toHaveTextContent(zh.settings.gate.error);
  expect(within(region).getByRole("button", { name: "开放新建协作任务" })).toBeVisible();
  view.unmount();
  state.gate = null;
  mount();
  expect(screen.queryByRole("region", { name: en.settings.gate.title })).not.toBeInTheDocument();
  expect(screen.getByText("Automatic deletion is not enabled.")).toBeVisible();
});

it("restores an unconfirmed gate request with its original reason and key before allowing a retry", async () => {
  const input: AdminControlInput = { id: scope, key: "22222222-2222-4222-8222-222222222222", action: "collaboration_gate", body: { action: "open_creation", reason: "Saved before the reload" } };
  state.draft = { scope: { server: "https://test.invalid", userId: "actor", organizationId: scope }, input, createdAt: 1 };
  state.lookup.mockResolvedValueOnce(null);
  mount();
  expect(screen.getByRole("heading", { name: "Open new collaboration issues" })).toBeVisible();
  await screen.findByText(en.operations.notRecorded);
  expect(state.lookup).toHaveBeenCalledWith(input);
  expect(screen.getByLabelText("Reason")).toHaveValue("Saved before the reload");
  expect(screen.getByLabelText("Reason")).toHaveAttribute("readonly");
  expect(screen.getByText(input.key)).not.toBeVisible();
  fireEvent.click(screen.getByText(en.identity.details));
  expect(screen.getByText(input.key)).toBeVisible();
  expect(screen.getByRole("button", { name: en.operations.retryOriginal })).toBeEnabled();
  expect(screen.getByRole("button", { name: en.operations.check })).toBeVisible();
});

it("shows the committed refusal when the switches changed before the request", async () => {
  state.submit.mockResolvedValueOnce({ ...receipt, state: "failed", resultCode: "collaboration_gate_conflict" });
  mount();
  fireEvent.click(within(section()).getByRole("button", { name: "Open new collaboration issues" }));
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Prepared earlier" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm operation" }));
  expect(await screen.findByText(en.operations.results.collaboration_gate_conflict)).toBeVisible();
  expect(screen.getByText(en.operations.states.failed)).toBeVisible();
});

it("shows effective thresholds and warns on invalid deployment values", () => {
  mount("zh-Hans");
  expect(screen.getByText(zh.settings.invalidTimeout)).toBeVisible();
  expect(screen.getByText(zh.alerts.rules.queue_timeout).nextElementSibling).toHaveTextContent("11");
  expect(screen.getByText(zh.alerts.rules.run_timeout).nextElementSibling).toHaveTextContent("60");
});

const rules: NonNullable<AdminSettings["alertThresholds"]> = {
  source: "deployment", version: "7", queueMinutes: 11, runMinutes: 60, allowedActions: ["alerts.configure"],
};
const updated = { ...receipt, kind: "alert.thresholds", targetKind: "alert_thresholds", resultCode: "alert_thresholds_updated" };

it("shows monitor-only delivery and edits an advertised offline threshold with the same version", async () => {
  state.aggregate = false;
  state.thresholds = { ...rules, offlineMinutes: 30 };
  state.submit.mockResolvedValueOnce(updated);
  const view = mount();
  expect(screen.getByText(/recorded here only/)).toBeVisible();
  state.aggregate = true;
  view.rerender(content());
  expect(screen.getByText(/eligible for external delivery/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: en.settings.thresholds.edit }));
  const offline = screen.getByRole("spinbutton", { name: "Terminal offline (minutes)" });
  expect(offline).toHaveValue(30);
  expect(offline).toHaveAttribute("min", "3");
  expect(offline).toHaveAttribute("max", "1439");
  fireEvent.change(offline, { target: { value: "75" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Night shifts" } });
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  await screen.findByText("Alert thresholds updated.");
  expect(state.submit).toHaveBeenCalledWith({ id: scope, action: "alert_thresholds", key: expect.any(String),
    body: { queueMinutes: 11, runMinutes: 60, offlineMinutes: 75, expectedVersion: "7", reason: "Night shifts" } });
});

it("submits both thresholds with a reason for this organization, then refreshes settings and links its audit", async () => {
  state.role = "ops_admin";
  state.thresholds = rules;
  state.submit.mockResolvedValueOnce(updated);
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Edit alert thresholds" }));
  const queue = screen.getByRole("spinbutton", { name: "Queue timeout (minutes)" });
  expect(queue).toHaveValue(11);
  fireEvent.change(queue, { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText("Run timeout (minutes)"), { target: { value: "90" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Peak hours" } });
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  expect(await screen.findByText("Alert thresholds updated.")).toBeVisible();
  expect(state.submit).toHaveBeenCalledWith({ id: scope, action: "alert_thresholds", key: expect.any(String),
    body: { queueMinutes: 8, runMinutes: 90, expectedVersion: "7", reason: "Peak hours" } });
  expect(state.settingsRefresh).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: en.operations.viewAudit }).getAttribute("href")).toContain("operation_id=operation");
});

it("requires both role and advertised configuration rights and keeps old servers read-only", () => {
  const view = mount();
  for (const [role, actions, allowed] of [["super_admin", [], true], ["super_admin", ["alerts.configure"], false],
    ["on_call", ["alerts.configure"], true], ["platform_observer", ["alerts.configure"], true]] as const) {
    state.role = role;
    state.actions = [...actions];
    state.thresholds = { ...rules, allowedActions: allowed ? ["alerts.configure"] : [] };
    view.rerender(content());
    expect(screen.queryByRole("button", { name: "Edit alert thresholds" })).toBeNull();
  }
});

it("preserves entered values and blocks stale or superseded confirmations during polling", () => {
  state.thresholds = rules;
  const view = mount("zh-Hans");
  fireEvent.click(screen.getByRole("button", { name: "修改告警阈值" }));
  fireEvent.change(screen.getByLabelText("排队超时（分钟）"), { target: { value: "9" } });
  state.settingsError = true;
  view.rerender(content("zh-Hans"));
  expect(screen.getByRole("button", { name: zh.operations.confirm })).toBeDisabled();
  state.settingsError = false;
  state.thresholds = { ...rules, version: "8", queueMinutes: 7 };
  view.rerender(content("zh-Hans"));
  expect(screen.getByLabelText("排队超时（分钟）")).toHaveValue(9);
  expect(screen.getByText(zh.operations.conflict)).toBeVisible();
  expect(screen.getByRole("button", { name: zh.operations.confirm })).toBeDisabled();
});

it("recovers the submitted threshold pair without offering it in the collaboration section", async () => {
  state.thresholds = rules;
  const input: AdminControlInput = { id: scope, key: "22222222-2222-4222-8222-222222222222", action: "alert_thresholds",
    body: { expectedVersion: "6", queueMinutes: 8, runMinutes: 64, reason: "Maintenance" } };
  state.draft = { scope: { server: "https://test.invalid", userId: "actor", organizationId: scope, namespace: "alert_thresholds" }, input, createdAt: 1 };
  state.lookup.mockResolvedValueOnce(null);
  state.submit.mockResolvedValueOnce({ ...updated, state: "failed", resultCode: "alert_thresholds_conflict" });
  mount();
  await screen.findByText(en.operations.notRecorded);
  expect(screen.getByLabelText("Run timeout (minutes)")).toHaveValue(64);
  expect(screen.getByLabelText("Run timeout (minutes)")).toHaveAttribute("readonly");
  expect(within(section()).getByRole("button", { name: "Open new collaboration issues" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: en.operations.retryOriginal }));
  expect(await screen.findByText(en.audit.resultCodes.alertThresholdsConflict)).toBeVisible();
  expect(state.submit).toHaveBeenCalledWith(input);
});

const until = "2026-10-27T00:30:00Z";
const silences: NonNullable<AdminSettings["alertSilences"]> = [
  { rule: "queue_timeout", version: "2", silencedUntil: null, allowedActions: ["alerts.configure"] },
  { rule: "run_timeout", version: "3", silencedUntil: until, allowedActions: ["alerts.configure"] },
];
const silenced = { ...receipt, kind: "alert.silence", targetKind: "alert_silence", resultCode: "alert_silenced" };

it("confirms one rule and duration, refreshes settings and links the exact audit", async () => {
  state.role = "ops_admin";
  state.silences = silences;
  state.submit.mockResolvedValueOnce(silenced);
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Silence Queue timeout" }));
  const duration = screen.getByRole("spinbutton", { name: "Silence duration (minutes)" });
  fireEvent.change(duration, { target: { value: "42" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Planned outage" } });
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  expect(await screen.findByText("Alert notifications silenced.")).toBeVisible();
  expect(state.submit).toHaveBeenCalledWith({ id: scope, action: "alert_silence", key: expect.any(String),
    body: { rule: "queue_timeout", durationMinutes: 42, expectedVersion: "2", reason: "Planned outage" } });
  expect(state.settingsRefresh).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: en.operations.viewAudit }).getAttribute("href")).toContain("operation_id=operation");
});

it("shows the expiry and ends an active silence only after explicit confirmation", async () => {
  state.silences = silences;
  state.submit.mockResolvedValueOnce({ ...silenced, resultCode: "alert_silence_cleared" });
  mount("zh-Hans");
  const area = within(screen.getByRole("region", { name: "告警静默" }));
  expect(area.getByText(/静默至/).querySelector("time")).toHaveAttribute("datetime", until);
  fireEvent.click(area.getByRole("button", { name: "解除执行运行超时静默" }));
  expect(area.queryByRole("spinbutton")).toBeNull();
  expect(state.submit).not.toHaveBeenCalled();
  fireEvent.change(area.getByLabelText(zh.operations.reason), { target: { value: "维护结束" } });
  fireEvent.click(area.getByRole("button", { name: zh.operations.confirm }));
  expect(await area.findByText("已解除告警静默。")).toBeVisible();
  expect(state.submit).toHaveBeenCalledWith({ id: scope, action: "alert_silence", key: expect.any(String),
    body: { rule: "run_timeout", durationMinutes: 0, expectedVersion: "3", reason: "维护结束" } });
});

it("keeps silence metadata readable with no write access and blocks expired confirmations after polling", () => {
  const view = mount();
  expect(screen.queryByRole("region", { name: "Alert silences" })).toBeNull();
  state.silences = silences;
  state.role = "on_call";
  view.rerender(content());
  const area = within(screen.getByRole("region", { name: "Alert silences" }));
  expect(area.getByText(/Silenced until/)).toBeVisible();
  expect(area.queryByRole("button")).toBeNull();
  state.role = "ops_admin";
  state.actions = [];
  view.rerender(content());
  expect(area.queryByRole("button")).toBeNull();
  state.actions = ["alerts.configure"];
  state.silences = silences.map(row => row.rule === "queue_timeout" ? { ...row, allowedActions: [] } : row);
  view.rerender(content());
  expect(area.queryByRole("button", { name: "Silence Queue timeout" })).toBeNull();
  fireEvent.click(area.getByRole("button", { name: "End silence for Execution timeout" }));
  state.silences = silences.map(row => ({ ...row, silencedUntil: null }));
  view.rerender(content());
  expect(area.getByText(en.operations.conflict)).toBeVisible();
  expect(area.getByRole("button", { name: en.operations.confirm })).toBeDisabled();
});

it("restores the original silence separately from the thresholds and gate", async () => {
  state.silences = silences;
  state.thresholds = rules;
  const input: AdminControlInput = { id: scope, key: "22222222-2222-4222-8222-222222222222", action: "alert_silence",
    body: { rule: "queue_timeout", expectedVersion: "2", durationMinutes: 12, reason: "Maintenance" } };
  state.draft = { scope: { server: "https://test.invalid", userId: "actor", organizationId: scope, namespace: "alert_silence" }, input, createdAt: 1 };
  state.lookup.mockResolvedValueOnce(null);
  state.submit.mockResolvedValueOnce({ ...silenced, state: "failed", resultCode: "alert_silence_conflict" });
  const view = mount();
  await screen.findByText(en.operations.notRecorded);
  expect(state.lookup).toHaveBeenCalledWith(input);
  const duration = screen.getByLabelText("Silence duration (minutes)");
  expect(duration).toHaveValue(12);
  expect(duration).toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Edit alert thresholds" })).toBeVisible();
  expect(within(section()).getByRole("button", { name: "Open new collaboration issues" })).toBeVisible();
  state.silences = silences.map(row => row.rule === "queue_timeout" ? { ...row, allowedActions: [] } : row);
  view.rerender(content());
  expect(screen.getByRole("button", { name: en.operations.retryOriginal })).toBeDisabled();
  expect(screen.getByRole("button", { name: en.operations.check })).toBeEnabled();
  state.silences = silences;
  view.rerender(content());
  fireEvent.click(screen.getByRole("button", { name: en.operations.retryOriginal }));
  expect(await screen.findByText(en.audit.resultCodes.alertSilenceConflict)).toBeVisible();
  expect(state.submit).toHaveBeenCalledWith(input);
});
