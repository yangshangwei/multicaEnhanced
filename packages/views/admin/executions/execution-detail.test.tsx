import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { AdminExecution } from "@multica/core/admin";
import { copyText } from "@multica/ui/lib/clipboard";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import { AdminExecutionDetailPage } from "./execution-detail";
const state = vi.hoisted(() => {
  const defaults: AdminExecution = {
    workspaceName: null, issueIdentifier: null, issueCreatedAt: null, agentName: null,
    runtimeName: null, accountableUserName: null, executionInstallationName: null,
    id: "run", workspaceId: "workspace", agentId: "agent", issueId: null, runtimeId: null, chatSessionId: null, autopilotRunId: null,
    accountableUserId: null, submittedInstallationId: null, executionInstallationId: null, provider: null, model: null,
    failureCode: null, parentTaskId: "parent", retryOfTaskId: "retry", rerunOfTaskId: null, status: "failed", source: "chat", attempt: 2,
    createdAt: "2026-10-01T00:00:00Z", dispatchedAt: null, startedAt: null, completedAt: null, usage: null,
    contentAccess: false, contentUrl: null, title: null, stateVersion: null, executionFence: null, allowedActions: []
  };
  return { isPending: false, isError: false, error: null as unknown, refetch: vi.fn(), defaults, data: { ...defaults } };
});
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  useAdminExecution: () => state, useAdminAccess: () => ({status: "ready", identity: {role: "platform_observer"}}), executionStatuses: [], executionSources: []
}));
vi.mock("@multica/ui/lib/clipboard", () => ({ copyText: vi.fn() }));
function mount(params = new URLSearchParams()) {
  return render(<I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{
      pathname: "/admin/tasks/run", searchParams: params, hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p
    }}>
      <AdminExecutionDetailPage id="run" />
    </NavigationProvider>
  </I18nProvider>);
}
beforeEach(() => {
  vi.clearAllMocks();
  state.data = { ...state.defaults };
  state.isError = false;
  state.error = null;
});
it("shows actual attempt links, missing usage and restricted content", () => {
  mount();
  expect(screen.getByText("No usage has been reported for this execution.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View original attempt" }).getAttribute("href")).toMatch(/^\/admin\/tasks\/retry\?/);
  expect(screen.queryByRole("link", { name: "Open original content" })).not.toBeInTheDocument();
  expect(screen.getAllByText("Not reported").length).toBeGreaterThan(0);
});
it("links to the latest direct rerun outcome while keeping original content restricted", () => {
  state.data.followup = { id: "next-run", kind: "rerun", status: "completed" };
  mount();
  const link = screen.getByRole("link", { name: /Latest direct rerun · Completed/ });
  expect(link.getAttribute("href")).toMatch(/^\/admin\/tasks\/next-run\?/);
  expect(screen.queryByRole("link", { name: "Open original content" })).not.toBeInTheDocument();
});
it("shows the full permitted title and keeps list context across details and lineage", () => {
  const title = "Investigate the deployment queue and preserve the complete diagnostic context for this execution";
  state.data.title = title;
  state.data.contentAccess = true;
  state.data.contentUrl = "/workspace/issues/issue";
  const returnTo = "/admin/tasks?status=failed&cursor=cursor&timezone=Asia%2FShanghai";
  mount(new URLSearchParams({ timezone: "Asia/Shanghai", return_to: returnTo }));
  expect(screen.getByText(title)).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "Execution details" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open original content" })).toHaveAttribute("href", "/workspace/issues/issue");
  expect(screen.getByRole("link", { name: "Back to executions" })).toHaveAttribute("href", returnTo);
  expect(document.querySelector("time")).toHaveTextContent("Asia/Shanghai");
  const lineage = new URL(screen.getByRole("link", { name: "View original attempt" }).getAttribute("href")!, "https://example.test");
  expect(lineage.searchParams.get("timezone")).toBe("Asia/Shanghai");
  expect(lineage.searchParams.get("return_to")).toBe(returnTo);
});
it("does not reveal a title when original-content access is restricted", () => {
  state.data.title = "Private task title";
  state.data.contentUrl = "/workspace/issues/private-issue";
  mount();
  expect(screen.queryByText("Private task title")).not.toBeInTheDocument();
  expect(screen.getByText("Restricted task")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open original content" })).not.toBeInTheDocument();
});
it("copies the full execution ID and announces the outcome", async () => {
  vi.mocked(copyText).mockResolvedValueOnce(true);
  mount();
  fireEvent.click(screen.getByText("Technical details"));
  fireEvent.click(screen.getByRole("button", { name: "Copy execution ID" }));
  expect(await screen.findByText("Execution ID copied")).toBeInTheDocument();
  expect(copyText).toHaveBeenCalledWith("run");
});
it("keeps full technical identifiers and raw failure code reachable without obscuring the summary", () => {
  Object.assign(state.data, {
    runtimeId: "runtime-id", accountableUserId: "owner-id", submittedInstallationId: "submitted-id", executionInstallationId: "target-id",
    provider: "test-provider", model: "test-model", failureCode: "REMOTE_RUNTIME_TIMEOUT",
  });
  mount();
  expect(screen.getByText("Failed")).toBeVisible();
  expect(screen.getByText("Conversation")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Time records" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Reported usage" })).toBeVisible();
  expect(screen.getByRole("link", { name: "View parent execution" })).toBeVisible();
  const disclosure = screen.getByText("Technical details").closest("details")!;
  expect(disclosure).not.toHaveAttribute("open");
  const identifiers = ["run", "workspace", "agent", "runtime-id", "owner-id", "submitted-id", "target-id", "test-provider", "test-model", "REMOTE_RUNTIME_TIMEOUT"];
  for (const value of identifiers) expect(within(disclosure).getByText(value)).not.toBeVisible();
  fireEvent.click(screen.getByText("Technical details"));
  for (const value of identifiers) expect(within(disclosure).getByText(value)).toBeVisible();
});
it("keeps the full execution ID selectable when copying fails", async () => {
  state.data.id = "00000000-0000-4000-8000-000000000001";
  vi.mocked(copyText).mockResolvedValueOnce(false);
  mount();
  fireEvent.click(screen.getByText("Technical details"));
  fireEvent.click(screen.getByRole("button", { name: "Copy execution ID" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not copy. Select and copy the execution ID below.");
  expect(screen.getByText(state.data.id)).toBeVisible();
  expect(screen.getByText(state.data.id)).toHaveClass("select-all");
  expect(copyText).toHaveBeenCalledWith(state.data.id);
});
it("links to the business task in its creation window and returns to the filtered alert", () => {
  const issueId = "00000000-0000-4000-8000-000000000006";
  const returnTo = "/admin/alerts/00000000-0000-4000-8000-000000000007?return_to=%2Fadmin%2Falerts%3Fstatus%3Dopen";
  Object.assign(state.data, { issueId, issueIdentifier: "DEL-5", issueCreatedAt: "2025-01-01T00:00:00Z", source: "issue" });
  mount(new URLSearchParams({ timezone: "Asia/Shanghai", return_to: returnTo }));
  expect(screen.getByRole("link", { name: "Back to alert" })).toHaveAttribute("href", returnTo);
  const target = new URL(screen.getByRole("link", { name: /DEL-5/ }).getAttribute("href")!, "https://example.test");
  expect(target.pathname).toBe("/admin/issues");
  expect(target.searchParams.get("issue_id")).toBe(issueId);
  expect(target.searchParams.get("time_from")).toBe("2025-01-01T00:00:00Z");
  expect(target.searchParams.get("timezone")).toBe("Asia/Shanghai");
});


it("keeps technical context during network recovery but hides private content", () => {
  state.isError = true;
  state.error = new TypeError("Network disconnected");
  Object.assign(state.data, { title: "PRIVATE", contentAccess: true, contentUrl: "/workspace/issues/task", runtimeName: "PRIVATE RUNTIME" });
  mount();
  expect(screen.getByRole("alert")).toHaveTextContent(en.identity.stale);
  expect(screen.getByRole("heading", { name: "Execution details" })).toBeVisible();
  expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open original content" })).not.toBeInTheDocument();
  expect(screen.getByText("Technical details")).toBeVisible();
});

it("labels the filtered operations inbox as the return destination", () => {
  const params = new URLSearchParams({ return_to: "/admin/operations?category=overdue&cursor=page2" });
  mount(params);
  expect(screen.getByRole("link", { name: en.operationInbox.back })).toHaveAttribute("href", params.get("return_to"));
});
