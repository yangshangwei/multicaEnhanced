import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import zh from "../../locales/zh-Hans/admin.json";
import { InstallationTelemetry } from "./installation-telemetry";

// The schema, time boundaries, denominators and role matrix belong to core/admin/installation-telemetry.test.ts.
const query = vi.hoisted(() => ({ data: {} as Record<string, unknown>, isError: false, refetch: vi.fn() }));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminInstallationTelemetry: () => query,
}));
const start = "2027-01-02T00:00:00Z", end = "2027-01-02T00:10:00Z";
const window = { timeFrom: start, timeTo: end, timezone: "UTC" };
const zero = { value: 0, samples: 1, received_at: "2027-01-02T00:09:10Z", coverage: 0.1 };
const absent = { value: null, samples: 0, received_at: null, coverage: 0 };
const resources = {
  cpu_busy_ratio: zero, memory_used_ratio: absent, disk_available_bytes: { ...zero, received_at: start },
  network_rx_bytes_per_second: { ...zero, value: 2048 }, network_tx_bytes_per_second: zero,
};
const origin = "/admin/installations?group=Production&cursor=page2";
const push = vi.fn();
const installation = { id: "install", deploymentId: "deployment", createdAt: start };

function panel(locale: "en" | "zh-Hans" = "en") {
  const searchParams = new URLSearchParams({ return_to: origin, timezone: "UTC" });
  return <I18nProvider locale={locale} resources={{ en: { admin: en }, "zh-Hans": { admin: zh } }}>
    <NavigationProvider value={{ pathname: "/admin/installations/install", searchParams, hash: "", push, replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      <InstallationTelemetry installation={installation} />
    </NavigationProvider>
  </I18nProvider>;
}
beforeEach(() => {
  query.isError = false;
  push.mockClear();
  query.data = {
    asOf: end, window, effectiveWindow: window, monitoringStartedAt: start, retiredAt: null, intervalSeconds: 60,
    onlineRate: 0.75, coverage: 0.8, expected: 10, reachable: 6, unreachable: 2, unknown: 1, missing: 1,
    gapCount: 2, gapsTruncated: false, gaps: [
      { timeFrom: "2027-01-02T00:09:00Z", timeTo: end, reasonCode: "not_sampled" },
      { timeFrom: start, timeTo: "2027-01-02T00:01:00Z", reasonCode: "heartbeat_missing" },
    ], resources,
  };
});

it("shows independent coverage and online rates, exposes each gap and marks older resource readings", () => {
  render(panel());
  const history = within(screen.getByRole("region", { name: "Daemon history" }));
  expect(history.getByText("75%")).toBeVisible();
  expect(history.getByText("80%")).toBeVisible();
  fireEvent.click(history.getByText("Gaps (2)"));
  expect(history.getByText(en.telemetry.reasons.not_sampled)).toBeVisible();
  expect(history.getByText(en.telemetry.reasons.heartbeat_missing)).toBeVisible();
  for (const value of ["0%", "0 B", "2 KiB/s", "0 B/s", "Not reported", "Historical"]) {
    expect(history.getAllByText(value)[0]).toBeVisible();
  }
});

it("keeps the list origin and timezone when choosing a preset or fixed range", () => {
  render(panel());
  const result = () => new URL(push.mock.calls.at(-1)![0], "https://test.invalid").searchParams;
  fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
  expect(result().get("return_to")).toBe(origin);
  expect(result().get("range")).toBe("7d");
  expect(result().get("timezone")).toBe("UTC");
  fireEvent.click(screen.getByText("Custom range"));
  fireEvent.change(screen.getByLabelText(en.observability.from), { target: { value: "2026-12-01T00:00" } });
  fireEvent.change(screen.getByLabelText(en.observability.to), { target: { value: "2026-12-01T00:10" } });
  fireEvent.click(screen.getByRole("button", { name: en.observability.apply }));
  expect(result().get("return_to")).toBe(origin);
  expect(result().get("time_to")).toBe("2026-12-01T00:10:00Z");
  expect(result().has("range")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: en.observability.reset }));
  expect(result().get("return_to")).toBe(origin);
});

it("withdraws resource values when absent and hides cached history after errors", () => {
  const view = render(panel("zh-Hans"));
  expect(screen.getByText("资源采样")).toBeVisible();
  query.data = { ...query.data, resources: undefined };
  view.rerender(panel("zh-Hans"));
  expect(screen.queryByText("资源采样")).toBeNull();
  expect(screen.getByText("在线率")).toBeVisible();
  query.isError = true;
  view.rerender(panel("zh-Hans"));
  expect(screen.queryByText("75%")).toBeNull();
  expect(screen.getByRole("alert")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: zh.telemetry.refresh }));
  expect(query.refetch).toHaveBeenCalled();
});

it("shows empty denominators before launch without presenting a zero rate or claiming current resources", () => {
  query.data = { ...query.data, expected: 0, reachable: 0, unreachable: 0, effectiveWindow: null, monitoringStartedAt: null,
    onlineRate: null, coverage: null, unknown: 0, missing: 0, gaps: [], gapCount: 0 };
  render(panel());
  expect(screen.getByText(en.telemetry.disabled)).toBeVisible();
  expect(screen.getAllByText(en.observability.noSamples)).toHaveLength(2);
  expect(screen.queryByText("0%")).toBeNull();
  expect(screen.queryByText(en.telemetry.resources)).toBeNull();
});

it("keeps sparse coverage visible even near rounded zero and 100%", () => {
  query.data = { ...query.data, onlineRate: 1 / 43199, coverage: 43199 / 43200, expected: 43200,
    reachable: 1, unreachable: 43198, missing: 1, unknown: 0, resources: undefined };
  render(panel());
  expect(screen.getByText("<0.01%")).toBeVisible();
  expect(screen.getByText(">99.99%")).toBeVisible();
});
