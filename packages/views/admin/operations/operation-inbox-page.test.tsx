import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import zh from "../../locales/zh-Hans/admin.json";
import { AdminOperationInboxPage, AdminOperationReviewPage } from "./operation-inbox-page";

const state = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111", target: "22222222-2222-4222-8222-222222222222",
  submit: vi.fn(), push: vi.fn(), own: false, canReview: false, stale: false, offered: false,
}));
vi.mock("@multica/core/admin", async original => ({ ...await original<typeof import("@multica/core/admin")>(),
  useAdminObservationScope: () => ({ scope: { userId: "actor" }, enabled: true, identity: { allowedActions: state.canReview ? ["operations.review"] : [] } }),
  useAdminUsers: () => ({ data: { items: [{ id: "actor", name: "Self" }, { id: state.target, name: "Incoming", username: "nextshift" }] } }),
  useAdminInbox: () => ({ isPending: false, isError: state.stale, error: state.stale ? new TypeError("Connection reset") : undefined, refetch: vi.fn(), data: {
    asOf: "2027-01-01T00:00:00Z", dataQuality: "complete", nextCursor: "more", items: [{
      id: state.id, kind: "task.cancel", category: "overdue", targetId: state.target, targetKind: "task", installationId: "33333333-3333-4333-8333-333333333333", version: "7",
      acceptedAt: "2026-01-01T00:00:00Z", ackDeadline: "2026-01-01T00:10:00Z", state: "applied", confirmation: "unconfirmed",
      resultCode: "awaiting_daemon_confirmation", ownOperation: state.own, review: "claim", reviewId: state.target, reviewerName: "On call",
      actorName: null, reviewedAt: "2027-01-01T00:00:00Z", allowedActions: ["handoff", "review", "offer"],
      ...(state.offered && { review: "offer", handoffNote: "Private handover", allowedActions: ["accept", "return"] }),
    }],
  } }),
  useAdminControlDraft: () => ({ draft: null, loading: false, error: false, reload: vi.fn() }),
  useAdminControlMutation: () => ({ mutateAsync: state.submit, isPending: false, reset: vi.fn() }),
  useAdminControlLookup: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
}));
beforeEach(() => { vi.clearAllMocks(); state.own = false; state.stale = false; state.canReview = false; state.offered = false; });
function tree(detail = false, locale: "en" | "zh-Hans" = "en") {
  const params = new URLSearchParams("category=overdue&timezone=Asia%2FShanghai");
  const pathname = detail ? `/admin/operations/${state.id}/review` : "/admin/operations";
  const searchParams = detail ? new URLSearchParams({ timezone: "Asia/Shanghai", return_to: "/admin/operations?" + params }) : params;
  return <I18nProvider locale={locale} resources={{ en: { admin: en }, "zh-Hans": { admin: zh } }}>
    <NavigationProvider value={{ pathname, searchParams, hash: "", push: state.push, replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      {detail ? <AdminOperationReviewPage id={state.id} /> : <AdminOperationInboxPage />}
    </NavigationProvider>
  </I18nProvider>;
}
it("shows overdue evidence without another actor's receipt and keeps pagination filters", () => {
  render(tree());
  expect(screen.getByText(en.operations.confirmations.unconfirmed)).toBeVisible();
  expect(screen.getByText(en.operations.states.applied)).toBeVisible();
  expect(screen.queryByRole("link", { name: en.audit.openReceipt })).not.toBeInTheDocument();
  const audit = new URL(screen.getByRole("link", { name: en.operationInbox.audit }).getAttribute("href")!, "https://test.invalid");
  expect(audit.searchParams.get("operation_id")).toBe(state.id);
  expect(audit.searchParams.get("timezone")).toBe("Asia/Shanghai");
  const installation = new URL(screen.getByRole("link", { name: /33333333/ }).getAttribute("href")!, "https://test.invalid");
  expect(installation.searchParams.get("return_to")).toBe("/admin/operations?category=overdue&timezone=Asia%2FShanghai");
  fireEvent.click(screen.getByRole("button", { name: en.executions.next }));
  expect(state.push).toHaveBeenCalledWith("/admin/operations?category=overdue&timezone=Asia%2FShanghai&cursor=more");
});
it("leaves review controls unavailable without current authority", () => {
  state.own = true;
  render(tree(true, "zh-Hans"));
  expect(screen.getByRole("link", { name: zh.audit.openReceipt })).toHaveAttribute("href", expect.stringContaining(state.id));
  expect(screen.getByRole("link", { name: zh.operationInbox.back })).toHaveAttribute("href", "/admin/operations?category=overdue&timezone=Asia%2FShanghai");
  expect(screen.queryByRole("button", { name: zh.operationInbox.actions.review })).not.toBeInTheDocument();
});
it("hides cached handover notes on a stale read or loss of review authority", () => {
  state.canReview = true;
  state.offered = true;
  const view = render(tree(true));
  expect(screen.getByText("Private handover")).toBeVisible();
  state.stale = true;
  view.rerender(tree(true));
  expect(screen.queryByText("Private handover")).not.toBeInTheDocument();
  expect(screen.getByText(en.operations.confirmations.unconfirmed)).toBeVisible();
  state.stale = false;
  state.canReview = false;
  view.rerender(tree(true));
  expect(screen.queryByText("Private handover")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: en.operationInbox.actions.accept })).not.toBeInTheDocument();
});
it("sends the handover note and recipient separately from the audit reason", () => {
  state.canReview = true;
  state.submit.mockImplementation(() => new Promise(() => {}));
  render(tree(true));
  fireEvent.click(screen.getByRole("button", { name: en.operationInbox.actions.offer }));
  expect(screen.queryByRole("option", { name: /Self/ })).not.toBeInTheDocument();
  const picker = screen.getByRole("combobox", { name: en.operationInbox.recipient });
  fireEvent.change(picker, { target: { value: state.target } });
  fireEvent.change(screen.getByLabelText(en.operationInbox.note), { target: { value: "  Inspect the machine  " } });
  fireEvent.change(screen.getByLabelText(en.operations.reason), { target: { value: "Shift change" } });
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  expect(state.submit).toHaveBeenCalledWith({ action: "inbox", id: state.id, key: expect.any(String), body: {
    action: "offer", expectedReviewId: state.target, expectedVersion: "7", reason: "Shift change",
    recipientId: state.target, handoffNote: "Inspect the machine",
  } });
});
it("requires confirmation with both revisions and keeps a stale draft read-only for submission", () => {
  state.canReview = true;
  state.submit.mockImplementation(() => new Promise(() => {}));
  const view = render(tree(true));
  fireEvent.click(screen.getByRole("button", { name: en.operationInbox.actions.handoff }));
  fireEvent.change(screen.getByLabelText(en.operations.reason), { target: { value: "Next shift" } });
  state.stale = true;
  view.rerender(tree(true));
  expect(screen.getByRole("button", { name: en.operations.confirm })).toBeDisabled();
  expect(screen.getByLabelText(en.operations.reason)).toHaveValue("Next shift");
  state.stale = false;
  view.rerender(tree(true));
  fireEvent.click(screen.getByRole("button", { name: en.operations.confirm }));
  expect(state.submit).toHaveBeenCalledWith({ action: "inbox", id: state.id, key: expect.any(String), body: {
    action: "handoff", expectedReviewId: state.target, expectedVersion: "7", reason: "Next shift",
  } });
});
