import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminInstallationDetailPage } from "./installation-detail-page";
import { AdminInstallationsPage } from "./installations-page";

const query = vi.hoisted(() => ({ isPaused: false, isError: false, error: new TypeError(), requestedAt: null as number | null }));
const axis = { state: "stopped", freshness: "fresh", observedAt: null };
const item = {
  id: "install", displayName: "Laptop", groups: [], lifecycle: "active", admission: "stopped",
  runtimeCount: 2, clientActivity: { ...axis, state: "inactive" }, daemonReachability: { ...axis, state: "reachable" },
  executionReadiness: axis, maintenance: {
    state: "ready", reasonCode: "drained", inflightCount: 0, unconfirmedCount: 0,
    heartbeatAt: "2026-10-01T00:00:00Z", observedAt: "2026-10-01T00:02:29Z", validForMs: 1000,
  },
};
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminAccess: () => ({ status: "ready", identity: { role: "platform_observer" } }),
  useAdminInstallationTelemetry: () => ({ isPending: true }),
  useAdminInstallation: () => ({ ...query, data: {
    requestedAt: query.requestedAt, installation: item, bindings: [], runtimes: [], users: [], asOf: item.maintenance.observedAt,
  } }),
  useAdminInstallations: () => ({ ...query, data: {
    requestedAt: query.requestedAt, items: [{ ...item, maintenance: { ...item.maintenance, state: "waiting", reasonCode: "inflight", inflightCount: 2 } }],
    dataQuality: "complete", asOf: item.maintenance.observedAt,
  } }),
}));

function content(list = false) {
  const pathname = list ? "/admin/installations" : "/admin/installations/install";
  return <I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{ pathname, searchParams: new URLSearchParams("timezone=Asia%2FShanghai"), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      {list ? <AdminInstallationsPage /> : <AdminInstallationDetailPage id="install" />}
    </NavigationProvider>
  </I18nProvider>;
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  query.isPaused = query.isError = false;
});

it("shows the maintenance stage and in-flight total in the existing readiness column", () => {
  query.requestedAt = Date.now();
  render(content(true));
  const cell = screen.getByRole("cell", { name: /Waiting for executions to finish/ });
  expect(cell).toHaveTextContent("Admission stopped");
  expect(cell).toHaveTextContent("2 in flight");
});
it("expires the last positive read even between polls and keeps observation times visible", () => {
  vi.useFakeTimers();
  query.requestedAt = Date.now() - 500;
  render(content());
  const panel = within(screen.getByRole("region", { name: "Maintenance" }));
  expect(panel.getByText("Ready for maintenance")).toBeVisible();
  expect(panel.getAllByText("0")).toHaveLength(2);
  expect(panel.getAllByText(/Asia\/Shanghai/)).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /resume/i })).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(500));
  expect(panel.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  expect(panel.getByText("Unable to confirm")).toBeVisible();
});
it("requires a new observation after losing connectivity, backgrounding or a refresh error", () => {
  vi.useFakeTimers();
  query.requestedAt = null;
  const view = render(content());
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  query.requestedAt = Date.now();
  view.rerender(content());
  expect(screen.getByText("Ready for maintenance")).toBeVisible();
  vi.advanceTimersByTime(100);
  const priorPoll = Date.now();
  vi.advanceTimersByTime(50);
  act(() => onlineManager.setOnline(false));
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  act(() => onlineManager.setOnline(true));
  // Even a resolved poll can still be waiting for React to render its data.
  query.requestedAt = priorPoll;
  view.rerender(content());
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  vi.advanceTimersByTime(1);
  query.requestedAt = Date.now();
  view.rerender(content());
  expect(screen.getByText("Ready for maintenance")).toBeVisible();
  act(() => focusManager.setFocused(false));
  act(() => focusManager.setFocused(true));
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  vi.advanceTimersByTime(1);
  query.requestedAt = Date.now();
  query.isPaused = true;
  view.rerender(content());
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
  query.isPaused = false;
  query.isError = true;
  view.rerender(content());
  expect(screen.queryByText("Ready for maintenance")).not.toBeInTheDocument();
});
