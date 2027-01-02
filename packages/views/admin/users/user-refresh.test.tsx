import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { ApiError } from "@multica/core/api";
import { AdminUserOperationUncertainError } from "@multica/core/admin";
import { NavigationProvider } from "../../navigation";
import { AdminUserDetailPage } from "./user-detail-page";
import en from "../../locales/en/admin.json";

const state = vi.hoisted(() => ({ error: null as Error | null, version: 1, role: "super_admin", submit: vi.fn(), find: vi.fn() }));
vi.mock("@multica/core/admin", async original => ({
  ...await original<typeof import("@multica/core/admin")>(),
  adminApiScope: () => "server",
  useAdminAccess: () => ({ identity: { userId: "actor", organizationId: "org", role: state.role } }),
  useAdminUser: () => ({ isPending: false, isError: !!state.error, error: state.error, refetch: vi.fn(), data: {
    user: { id: "account", name: "Example account", username: "example", status: "active", platformRole: null, authVersion: state.version, workspaceCount: 0, createdAt: "2026-10-01T00:00:00Z", allowedActions: ["disable"] },
    memberships: [], membershipsTruncated: false,
  } }),
  useAdminUserMutation: () => ({ mutateAsync: state.submit, reset: vi.fn(), isPending: false }),
  useAdminUserLookup: (scope: unknown) => ({ mutateAsync: (key: string) => state.find(scope, key), reset: vi.fn(), isPending: false }),
}));
function content() {
  return <I18nProvider locale="en" resources={{ en: { admin: en } }}>
    <NavigationProvider value={{ push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/admin/users/account", searchParams: new URLSearchParams(), hash: "", getShareableUrl: path => path }}><AdminUserDetailPage id="account" /></NavigationProvider>
  </I18nProvider>;
}
function edit() {
  const view = render(content());
  fireEvent.click(screen.getByRole("button", { name: en.users.disable }));
  fireEvent.change(screen.getByLabelText(en.users.reason), { target: { value: "Review access" } });
  fireEvent.change(screen.getByLabelText(en.users.password), { target: { value: "test-input" } });
  return view;
}
beforeEach(() => { vi.resetAllMocks(); state.error = null; state.version = 1; state.role = "super_admin"; });
it("keeps the reason, blocks a stale confirmation, and requires new confirmation after a version change", () => {
  const view = edit();
  state.error = new ApiError("Outage", 503, "Unavailable");
  view.rerender(content());
  expect(screen.getByLabelText(en.users.reason)).toHaveValue("Review access");
  expect(screen.getByRole("button", { name: en.users.submit })).toBeDisabled();
  state.error = null;
  view.rerender(content());
  expect(screen.getByLabelText(en.users.reason)).toHaveValue("Review access");
  expect(screen.getByLabelText(en.users.password)).toHaveValue("");
  expect(screen.getByRole("button", { name: en.users.submit })).toBeEnabled();
  state.version++;
  view.rerender(content());
  expect(screen.getByRole("button", { name: en.users.submit })).toBeDisabled();
  expect(screen.getByText(en.users.conflict)).toBeVisible();
  state.role = "platform_observer";
  view.rerender(content());
  expect(screen.queryByLabelText(en.users.reason)).not.toBeInTheDocument();
  expect(state.submit).not.toHaveBeenCalled();
});
it("retains the original status lookup and resolved receipt during a 503", async () => {
  const view = edit();
  state.submit.mockRejectedValueOnce(new AdminUserOperationUncertainError("ignored"));
  state.find.mockResolvedValueOnce({ id: "receipt", targetId: "account", kind: "user.disable", state: "applied" });
  fireEvent.click(screen.getByRole("button", { name: en.users.submit }));
  await screen.findByText(en.users.uncertain);
  state.error = new ApiError("Outage", 503, "Unavailable");
  view.rerender(content());
  fireEvent.click(screen.getByRole("button", { name: en.users.checkStatus }));
  await screen.findByText(en.users.succeeded);
  expect(state.find.mock.calls[0]?.[1]).toBe(state.submit.mock.calls[0]?.[0].key);
  state.error = null;
  view.rerender(content());
  expect(screen.getByText(en.users.succeeded)).toBeVisible();
  expect(state.submit).toHaveBeenCalledOnce();
});
it("removes old data and confirmation on access loss", () => {
  const view = edit();
  state.error = new ApiError("Denied", 403, "Forbidden");
  view.rerender(content());
  expect(screen.queryByLabelText(en.users.reason)).not.toBeInTheDocument();
  expect(screen.queryByText("Example account")).not.toBeInTheDocument();
});
