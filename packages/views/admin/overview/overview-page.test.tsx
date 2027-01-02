import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@multica/core/i18n/react";
import type { AdminOverview } from "@multica/core/admin";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminOverviewPage } from "./overview-page";
const state = vi.hoisted(() => ({ error: false, fetching: false, ready: null as number | null, refetch: vi.fn(), analysis: {} as Partial<AdminOverview> }));
beforeEach(() => { state.error = false; state.fetching = false; state.ready = null; state.analysis = {}; state.refetch.mockClear(); });
vi.mock("@multica/core/admin", async original => ({ ...await original<typeof import("@multica/core/admin")>(), useAdminHealth: () => ({ isError: false, refetch: vi.fn() }), useAdminOverview: () => ({ isPending: false, isError: state.error, isFetching: state.fetching, refetch: state.refetch, data: {
  asOf: "2026-10-02T00:00:00Z", dataQuality: "partial", ruleVersion: "1", window: { timeFrom: "2026-10-01T00:00:00Z", timeTo: "2026-10-02T00:00:00Z", timezone: "Asia/Shanghai" },
  ...state.analysis,
  installations: { total: 2, retired: 0, clientActive: null, daemonReachable: null, ready: state.ready, unassociated: 1 },
  executions: { completed: 0, failed: 0, cancelled: 1, unfinished: 2, queued: 1, running: 1, successRate: null, queueSeconds: { p50: null, p95: null, samples: 0, lowerBoundSamples: 1, unknownSamples: 1 }, runSeconds: { p50: null, p95: null, samples: 0 } },
  usage: { totalTokens: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, missingTasks: 1, unpricedTasks: 1, quality: "unknown" }, alerts: { open: 1, acknowledged: 0, resolved: 2, closed: 3 },
} }) }));
function mount() { return render(<I18nProvider locale="en" resources={{ en: { admin: en } }}><NavigationProvider value={{ pathname: "/admin", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}><AdminOverviewPage /></NavigationProvider></I18nProvider>); }
it("shows no-sample outcomes and unknown usage with a finished-window drilldown", () => {
  state.error = false; mount();
  expect(screen.getByText("No samples")).toBeInTheDocument();
  expect(screen.getByText(/not a bill/)).toBeInTheDocument();
  const href = screen.getByRole("link", { name: "Failed" }).getAttribute("href")!;
  expect(new URL(href, "https://test.invalid").searchParams.get("time_basis")).toBe("finished");
  expect(new URL(href, "https://test.invalid").searchParams.get("timezone")).toBe("Asia/Shanghai");
  const liveParams = new URL(screen.getByRole("link", { name: "Queued" }).getAttribute("href")!, "https://test.invalid").searchParams;
  expect(liveParams.get("state_scope")).toBe("current");
  expect(liveParams.get("timezone")).toBe("Asia/Shanghai");
  expect(liveParams.has("time_from")).toBe(false);
});
it("shows current attention items before capacity and historical filters", () => {
  state.error = false; const { container } = mount();
  const attention = screen.getByRole("heading", { name: "Needs attention now" });
  const current = screen.getByRole("heading", { name: "Current snapshot" });
  expect(attention.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(current.compareDocumentPosition(container.querySelector("form")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it("does not present stale cached numbers as a successful source read", () => {
  state.error = true; mount();
  expect(screen.getByRole("alert")).toHaveTextContent("Data could not be loaded");
  expect(screen.queryByText("Execution success rate")).not.toBeInTheDocument();
});
it("pins inactive alert history to first-seen window while active alerts retain all ages", () => {
  state.error = false; mount();
  for (const [label, status] of [["Recovered alerts", "resolved"], ["Closed alerts", "closed"]]) {
    const href = screen.getByRole("link", { name: label }).getAttribute("href")!;
    const params = new URL(href, "https://test.invalid").searchParams;
    expect(params.get("status")).toBe(status);
    expect(params.get("time_from")).toBe("2026-10-01T00:00:00Z");
    expect(params.get("time_to")).toBe("2026-10-02T00:00:00Z");
    expect(params.get("timezone")).toBe("Asia/Shanghai");
  }
  for (const label of ["Open alerts", "Acknowledged alerts"]) {
    const href = screen.getByRole("link", { name: label }).getAttribute("href")!;
    expect(new URL(href, "https://test.invalid").searchParams.has("time_from")).toBe(false);
    expect(new URL(href, "https://test.invalid").searchParams.get("timezone")).toBe("Asia/Shanghai");
  }
  expect(screen.getByRole("heading", { name: "Alert history first observed in this window" })).toBeInTheDocument();
});

it("keeps highlighted metrics accessible and distinguishes unknown readiness from zero", () => {
  const view = mount();
  expect(screen.getByRole("link", { name: "Running" })).toHaveAccessibleDescription("1");
  const ready = screen.getByText("Ready to execute").closest("div")!;
  expect(within(ready).getByRole("definition")).toHaveTextContent("Unknown");
  view.unmount();
  state.ready = 0;
  mount();
  const zero = screen.getByText("Ready to execute").closest("div")!;
  expect(within(zero).getByRole("definition")).toHaveTextContent(/^0$/);
});
it("refreshes the overview without changing its historical filters", async () => {
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(state.refetch).toHaveBeenCalledOnce();
});
it("prevents overlapping manual refreshes while the overview is fetching", () => {
  state.fetching = true;
  mount();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
});

it("distinguishes the historical cutoff and advances the same duration only on request", async () => {
  const push = vi.fn();
  render(<I18nProvider locale="en" resources={{ en: { admin: en } }}><NavigationProvider value={{ pathname: "/admin", searchParams: new URLSearchParams(), hash: "", push, replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}><AdminOverviewPage /></NavigationProvider></I18nProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Update through now" }));
  const target = new URL(push.mock.calls[0]![0], "https://test.invalid");
  const end = Date.parse(target.searchParams.get("time_to")!);
  expect(Math.abs(Date.now() - end)).toBeLessThan(3000);
  expect(end - Date.parse(target.searchParams.get("time_from")!)).toBe(86400000);
  expect(target.searchParams.get("timezone")).toBe("Asia/Shanghai");
});

it("does not infer health from an empty alert count and links to each scoped queue", () => {
  mount();
  expect(screen.getByText(en.workbench.healthUnknown)).toBeVisible();
  for (const name of ["pending", "overdue", "unavailable", "failed"] as const) {
    expect(screen.getByRole("link", { name: en.workbench[name] }).getAttribute("href")).toContain("category=" + name);
  }
  expect(screen.getByRole("link", { name: en.workbench.long_queue }).getAttribute("href")).toContain("problem=long_queue");
  expect(screen.getByRole("link", { name: en.workbench.unreachable }).getAttribute("href")).toContain("condition=unreachable");
  expect(screen.getByRole("link", { name: en.workbench.critical }).getAttribute("href")).toContain("severity=critical");
});

it("preserves reported cost precision without inferring missing prices", async () => {
  const { reportedUSD } = await import("./workbench");
  expect(reportedUSD(null)).toBeNull();
  expect(reportedUSD("0")).toBe("0.00");
  expect(reportedUSD("90071992547409921")).toBe("9007199.2547409921");
});

it("opens the matching failed attempts for ranked subjects and local day comparisons", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  state.analysis = {
    failureRanks: [
      { kind: "workspace_id", key: id, label: "West", count: 2 },
      { kind: "agent_id", key: id, label: null, count: 1 },
      { kind: "model", key: "family/model+1", label: null, count: 2 },
    ],
    failureComparison: {
      today: { timeFrom: "2026-10-01T16:00:00Z", timeTo: "2026-10-02T00:00:00Z", completed: 0, failed: 0 },
      yesterday: { timeFrom: "2026-09-30T16:00:00Z", timeTo: "2026-10-01T00:00:00Z", completed: 6, failed: 2 },
    },
  };
  mount();
  for (const [match, kind, key] of [[/West/, "workspace_id", id], [/11111111/, "agent_id", id], [/family\/model\+1/, "model", "family/model+1"]] as const) {
    const url = new URL(screen.getByRole("link", { name: match }).getAttribute("href")!, "https://test.invalid");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      [kind]: key, status: "failed", time_basis: "finished", time_from: "2026-10-01T00:00:00Z", time_to: "2026-10-02T00:00:00Z", timezone: "Asia/Shanghai",
    });
  }
  const yesterday = screen.getByRole("link", { name: "Yesterday through the same time" });
  expect(new URL(yesterday.getAttribute("href")!, "https://test.invalid").searchParams.get("time_from")).toBe("2026-09-30T16:00:00Z");
  expect(yesterday.closest("div")).toHaveTextContent("25%");
  expect(screen.getByText("Today’s failure rate").closest("div")).toHaveTextContent("No samples");
});
