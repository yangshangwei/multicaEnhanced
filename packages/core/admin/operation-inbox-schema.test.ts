// @vitest-environment node
import { expect, it } from "vitest";
import { inboxReviewChangeSchema, parseAdminInbox } from "./operation-inbox-schema";

const id = "11111111-1111-4111-8111-111111111111";
const asOf = "2027-01-01T12:00:00Z";
const row = {
  id, version: "42", target_id: id, target_kind: "task", kind: "task.cancel", installation_id: null,
  category: "unavailable", state: "succeeded", confirmation: "unavailable", result_code: "already_cancelled_unverified",
  actor_name: null, own_operation: false, accepted_at: asOf, ack_deadline: null,
  review: "review", review_id: id, reviewer_name: "Operator", reviewed_at: asOf, allowed_actions: [],
};
const page = { scope: id, as_of: asOf, data_quality: "complete" };

it("keeps terminal evidence independent of human review and excludes sensitive fields", () => {
  const item = parseAdminInbox({ ...page, items: [{ ...row, reason: "private", idempotency_key: "private" }] })?.items[0];
  expect(item).toMatchObject({ state: "succeeded", confirmation: "unavailable", review: "review", ownOperation: false, reviewId: id });
  expect(JSON.stringify(item)).not.toContain("private");
});

it("rejects an incomplete review revision or an unsupported category", () => {
  expect(parseAdminInbox({ ...page, items: [{ ...row, review_id: null }] })).toBeNull();
  expect(parseAdminInbox({ ...page, items: [{ ...row, category: "not_applicable" }] })).toBeNull();
  expect(parseAdminInbox({ ...page, items: [{ ...row, state: "future" }] })?.items[0]?.state).toBe("unknown");
});

it("accepts version strings without rounding and applies the shared reason limit", () => {
  const input = { action: "handoff", expectedReviewId: id, expectedVersion: "9007199254740993", reason: "  Follow up  " };
  expect(inboxReviewChangeSchema.parse(input)).toEqual({ ...input, reason: "Follow up" });
  expect(inboxReviewChangeSchema.safeParse({ ...input, reason: "中".repeat(334) }).success).toBe(false);
});
