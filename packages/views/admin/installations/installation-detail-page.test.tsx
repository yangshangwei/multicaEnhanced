import { expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminInstallationDetailPage } from "./installation-detail-page";
const extra = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
const axis = {
  state: "unknown", freshness: "unknown", observedAt: null, source: "none", reasonCode: "missing"
};
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminAccess: () => ({status: "ready", identity: {role: "platform_observer"}}),
  useAdminInstallationTelemetry: () => ({ isPending: true }),
  useAdminInstallation: () => ({
    isPending: false, isError: false, refetch: vi.fn(), data: {
      installation: {
        id: "install", displayName: "Managed laptop", deploymentId: "deployment", responsibleUserId: null, desktopVersion: null, os: null, groups: [], lifecycle: "active", runtimeCount: 0, clientActivity: axis, daemonReachability: axis, executionReadiness: axis
      }, asOf: "2026-10-01T00:00:00Z", bindings: [], runtimes: [], users: [], detailsTruncated: false, ...extra.data
    }
  })
}));
it("presents unknown evidence and a scoped execution link without machine controls", () => {
  render(<I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{
      pathname: "/admin/installations/install", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p
    }}>
      <AdminInstallationDetailPage id="install" />
    </NavigationProvider>
  </I18nProvider>);
  expect(screen.getAllByText("Unknown")).toHaveLength(3);
  expect(screen.getByText("No verified daemon binding yet.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View executions" })).toHaveAttribute("href", "/admin/tasks?installation_id=install");
  expect(screen.queryByRole("button", { name: /stop|upgrade|shell/i })).not.toBeInTheDocument();
  expect(screen.getByText("Active")).toBeInTheDocument();
});
it("returns to the filtered installation list", () => {
  const params = new URLSearchParams({ timezone: "Asia/Shanghai", return_to: "/admin/installations?lifecycle=active&cursor=page2" });
  render(<I18nProvider locale="en" resources={{ en: { admin: en } }}><NavigationProvider value={{ pathname: "/admin/installations/install", searchParams: params, hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}><AdminInstallationDetailPage id="install" /></NavigationProvider></I18nProvider>);
  expect(screen.getByRole("link", { name: "Back to installations" })).toHaveAttribute("href", "/admin/installations?lifecycle=active&cursor=page2");
  expect(new URL(screen.getByRole("link", { name: "View executions" }).getAttribute("href")!, "https://test.invalid").searchParams.get("timezone")).toBe("Asia/Shanghai");
});

it("resolves only a runtime's matching binding and preserves the originating alert", () => {
  const runtime = { id: "runtime", workspaceId: "workspace", principalUserId: "owner", bindingId: "binding", runtimeName: "Build engine", provider: "codex", runningTasks: 0, status: "online" };
  extra.data = {
    runtimes: [runtime, { ...runtime, id: "other", runtimeName: "Different engine", principalUserId: "different" }],
    bindings: [{ id: "binding", workspaceId: "workspace", principalUserId: "owner", principalUserName: "Release operator", workspaceName: "Delivery", state: "active", authenticatedAt: "2026-10-01T00:00:00Z" }],
  };
  const origin = "/admin/alerts/00000000-0000-4000-8000-000000000001";
  const params = new URLSearchParams({ timezone: "Asia/Shanghai", return_to: origin });
  render(<I18nProvider locale="en" resources={{ en: { admin: en } }}><NavigationProvider value={{ pathname: "/admin/installations/install", searchParams: params, hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}><AdminInstallationDetailPage id="install" /></NavigationProvider></I18nProvider>);
  expect(screen.getByRole("link", { name: "Back to alert" })).toHaveAttribute("href", origin);
  const row = screen.getByRole("row", { name: /Build engine/ });
  expect(row).toHaveTextContent("Release operator");
  expect(row).toHaveTextContent("Delivery");
  expect(within(row).getByText("owner")).not.toBeVisible();
  expect(screen.getByRole("row", { name: /Different engine/ })).not.toHaveTextContent("Release operator");
  extra.data = {};
});
