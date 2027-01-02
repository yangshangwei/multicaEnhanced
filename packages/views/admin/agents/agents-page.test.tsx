import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { AdminAgent } from "@multica/core/admin";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminAgentsPage, AdminAgentDetailPage } from "./agents-page";

const id = "11111111-1111-4111-8111-111111111111";
const alertPath = "/admin/alerts/22222222-2222-4222-8222-222222222222";
const detailPath = `/admin/agents/${id}`;
const window = { timeFrom: "2026-09-01T01:02:03.123456Z", timeTo: "2026-09-02T01:02:03.123456Z", timezone: "Asia/Shanghai" };
const page = { asOf: window.timeTo, window, dataQuality: "complete" };
const agent: AdminAgent = {
  id, name: "Reporter", workspaceId: "33333333-3333-4333-8333-333333333333", workspaceName: "Ops", workspaceSlug: "ops",
  model: "fixture-model", archived: false, runtimeId: "runtime", runtimeLabel: "Linux runner", provider: "codex",
  installationId: "44444444-4444-4444-8444-444444444444", completed: 1, failed: 1, cancelled: 1, successRate: 0.5,
  runSeconds: { p50: 0, p95: 34.349999999999994, samples: 2 },
  lastFailure: { id: "55555555-5555-4555-8555-555555555555", code: "unrecognized", completedAt: window.timeFrom },
  usage: { totalTokens: 30, inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0,
    reportedTasks: 2, missingTasks: 1, unpricedTasks: 1, reportedCostUsdTicks: "0" },
};
const state = vi.hoisted(() => ({ error: false, items: [] as AdminAgent[], push: vi.fn(), refetch: vi.fn() }));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminAgents: () => ({ data: { ...page, items: state.items, nextCursor: "signed-next" }, isError: state.error, refetch: state.refetch }),
  useAdminAgent: () => ({ data: { ...page, agent: state.items[0] }, isError: state.error, refetch: state.refetch }),
}));

function content(pathname = "/admin/agents", searchParams = new URLSearchParams()) {
  return <I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{ pathname, searchParams, hash: "", push: state.push, replace: vi.fn(), back: vi.fn(), getShareableUrl: path => path }}>
      {pathname === detailPath ? <AdminAgentDetailPage id={id} /> : <AdminAgentsPage />}
    </NavigationProvider>
  </I18nProvider>;
}
const link = (name: string) => new URL(screen.getByRole("link", { name }).getAttribute("href")!, "https://test.invalid");
const value = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;
beforeEach(() => { vi.clearAllMocks(); state.items = [agent]; state.error = false; });

it("preserves the list cursor and filters while opening the exact returned window", () => {
  render(content("/admin/agents", new URLSearchParams({ q: "Rep", cursor: "signed", include_archived: "true" })));
  const target = link("Reporter");
  expect(target.pathname).toBe(detailPath);
  expect(target.searchParams.get("time_from")).toBe(window.timeFrom);
  expect(target.searchParams.get("time_to")).toBe(window.timeTo);
  expect(target.searchParams.get("timezone")).toBe(window.timezone);
  expect(target.searchParams.has("cursor")).toBe(false);
  const back = new URL(target.searchParams.get("return_to")!, target);
  expect(back.searchParams.get("cursor")).toBe("signed");
  expect(back.searchParams.get("q")).toBe("Rep");
  expect(screen.getByLabelText("Directory")).toHaveValue("true");
  expect(screen.getByLabelText(en.agents.search)).toBeVisible();
  expect(screen.getByLabelText(en.observability.from).closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(state.push).toHaveBeenCalledWith(expect.stringContaining("cursor=signed-next"));
});

it("distinguishes no samples, missing reports, zero and unpriced usage on authorized details", () => {
  render(content(detailPath, new URLSearchParams({ return_to: alertPath })));
  expect(link("Back to alert").pathname).toBe(alertPath);
  expect(link("Open workspace").pathname).toBe("/ops/issues");
  expect(link("View installation").pathname).toBe(`/admin/installations/${agent.installationId}`);
  expect(link("View latest failure").pathname).toBe(`/admin/tasks/${agent.lastFailure!.id}`);
  expect(screen.queryByText("unrecognized")).toBeNull();
  expect(screen.getByText("Linux runner (Codex)")).toBeVisible();
  expect(value(en.observability.successRate)).toHaveTextContent("50%");
  expect(value(en.observability.p50)).toHaveTextContent(/^0$/);
  expect(value(en.observability.p95)).toHaveTextContent(/^34\.35$/);
  expect(value(en.observability.totalTokens)).toHaveTextContent(/^30$/);
  expect(value(en.observability.missingUsage)).toHaveTextContent(/^1$/);
  expect(value(en.observability.unpriced)).toHaveTextContent(/^1$/);
  expect(value(en.workbench.cost)).toHaveTextContent(/^0\.00$/);
  const executions = link("View executions").searchParams;
  expect(executions.get("agent_id")).toBe(id);
  expect(executions.get("time_basis")).toBe("finished");
  expect(executions.get("time_from")).toBe(window.timeFrom);
  expect(executions.get("time_to")).toBe(window.timeTo);
  const alerts = link("View active alerts").searchParams;
  expect(alerts.get("subject_kind")).toBe("agent");
  expect(alerts.get("subject_id")).toBe(id);
  expect(alerts.has("status")).toBe(false);
  expect(alerts.has("time_from")).toBe(false);
  expect(alerts.has("time_to")).toBe(false);
});

it("keeps the restricted archived identity without a private link or invented zero", () => {
  state.items = [{ ...agent, name: null, archived: true, workspaceName: null, workspaceSlug: null, model: null,
    runtimeId: null, installationId: null, runtimeLabel: null, provider: null, completed: 0, failed: 0, cancelled: 1, successRate: null,
    lastFailure: null, runSeconds: { samples: 0, p50: null, p95: null },
    usage: { totalTokens: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null,
      reportedTasks: 0, missingTasks: 1, unpricedTasks: 0, reportedCostUsdTicks: null } }];
  const ui = render(content());
  const target = link("Restricted agent · 11111111");
  ui.rerender(content(detailPath, target.searchParams));
  expect(screen.getByText("Archived")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Open workspace|View installation|View latest failure/ })).toBeNull();
  expect(value(en.observability.successRate)).toHaveTextContent("No samples");
  expect(value(en.observability.p50)).toHaveTextContent("No samples");
  expect(value(en.observability.totalTokens)).toHaveTextContent("Not reported");
  expect(link("Back to agents").pathname).toBe("/admin/agents");
});

it.each(["/admin/agents", detailPath])("hides previously authorized data on failed refresh at %s", pathname => {
  const ui = render(content(pathname));
  expect(screen.getByText("Reporter")).toBeVisible();
  state.error = true;
  ui.rerender(content(pathname));
  expect(screen.queryByText("Reporter")).toBeNull();
  expect(screen.queryByText("Ops")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open workspace" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(state.refetch).toHaveBeenCalledOnce();
});
