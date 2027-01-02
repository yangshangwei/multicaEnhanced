// @vitest-environment node
import { expect, it } from "vitest";
import { adminDetailHref, adminReturnHref } from "./view-params";
import { parseAdminAlertDeliveries } from "./alert-delivery-schema";

const id = "11111111-1111-4111-8111-111111111111";
const now = "2027-01-01T10:00:00Z";
const item = {
  id, alert_id: id, channel: "webhook", event: "opened", rule: "queue_timeout", severity: "warning",
  observed_at: now, status: "queued", attempts: 1, error_code: "network", retry_at: now, finished_at: null,
};
const page = {
  items: [item], channels: ["webhook"], invalid_channels: [], scope: id, as_of: now, data_quality: "complete",
  window: { time_from: "2027-01-01T00:00:00Z", time_to: now, timezone: "UTC" },
};
it("decodes scoped retries and drops private destination and diagnostic fields", () => {
  const data = parseAdminAlertDeliveries({ ...page, items: [{ ...item, url: "private", message: "private", error_code: "private" }] });
  expect(data?.items[0]).toMatchObject({ alertId: id, errorCode: "unknown", retryAt: now, finishedAt: null });
  expect(JSON.stringify(data)).not.toContain("private");
});
it("does not infer acceptance from missing or malformed fields", () => {
  expect(parseAdminAlertDeliveries({ ...page, items: [{ ...item, id: "bad" }] })).toBeNull();
  expect(parseAdminAlertDeliveries({ ...page, items: [{ ...item, status: "delivered" }] })).toBeNull();
  expect(parseAdminAlertDeliveries({ ...page, items: [{ ...item, status: "future" }] })?.items[0]?.status).toBe("unknown");
  expect(parseAdminAlertDeliveries({ ...page, channels: null })).toBeNull();
});
it("distinguishes paused retries from terminal suppression and accepts older deliveries", () => {
  const until = "2027-01-01T11:00:00Z";
  const suppressed = { ...item, status: "suppressed", attempts: 0, retry_at: null, error_code: null, finished_at: now };
  const rows = parseAdminAlertDeliveries({ ...page, items: [item, { ...item, silenced_until: until }, suppressed] })?.items;
  expect(rows?.[0]?.silencedUntil).toBeNull();
  expect(rows?.[1]).toMatchObject({ status: "queued", silencedUntil: until });
  expect(rows?.[2]).toMatchObject({ status: "suppressed", silencedUntil: null, finishedAt: now });
  for (const invalid of [{ ...item, silenced_until: "bad" }, { ...suppressed, finished_at: null }, { ...suppressed, silenced_until: until }]) {
    expect(parseAdminAlertDeliveries({ ...page, items: [invalid] })).toBeNull();
  }
});
it("keeps the current on-call delay separate from an individual escalation's scheduled time", () => {
  const scheduled = "2027-01-01T10:15:00Z";
  const escalation = { ...item, channel: "escalation", event: "escalated", attempts: 0, error_code: null, retry_at: null };
  const data = parseAdminAlertDeliveries({
    ...page, channels: ["escalation"], escalation_minutes: 1, escalation_url: "private",
    items: [{ ...escalation, scheduled_at: scheduled }, { ...escalation, status: "suppressed", finished_at: now },
      { ...escalation, event: "recovered", status: "delivered", attempts: 1, finished_at: now }],
  });
  expect(data).toMatchObject({ channels: ["escalation"], escalationMinutes: 1, items: [
    { channel: "escalation", event: "escalated", scheduledAt: scheduled },
    { status: "suppressed", scheduledAt: null }, { event: "recovered", scheduledAt: null },
  ] });
  expect(JSON.stringify(data)).not.toContain("private");
  expect(parseAdminAlertDeliveries(page)).toMatchObject({ escalationMinutes: null, items: [{ scheduledAt: null }] });
  expect(parseAdminAlertDeliveries({ ...page, invalid_channels: ["escalation"], escalation_minutes: null })?.invalidChannels).toEqual(["escalation"]);
});
it.each(["consecutive_failures", "installation_offline", "failure_rate", "capacity_shortage"])("recognizes %s through an on-call recovery", rule => {
  const recovery = { ...item, channel: "escalation", event: "recovered", rule };
  expect(parseAdminAlertDeliveries({ ...page, channels: ["escalation"], items: [recovery] })?.items[0])
    .toMatchObject({ rule, channel: "escalation", event: "recovered" });
});
it("rejects malformed on-call delays and contradictory schedules", () => {
  for (const escalation_minutes of [0, 1.5, 43201, "15"]) {
    expect(parseAdminAlertDeliveries({ ...page, channels: ["escalation"], escalation_minutes })).toBeNull();
  }
  const escalation = { ...item, channel: "escalation", event: "escalated", attempts: 0, error_code: null, retry_at: null, scheduled_at: now };
  for (const invalid of [
    { scheduled_at: "bad" }, { event: "recovered" }, { channel: "webhook" }, { attempts: 1 },
    { status: "suppressed", finished_at: now }, { retry_at: now },
  ]) {
    expect(parseAdminAlertDeliveries({ ...page, items: [{ ...escalation, ...invalid }] })).toBeNull();
  }
});
it("retains the event identity alongside a complete, bounded delivery group", () => {
  const group = "22222222-2222-4222-8222-222222222222";
  const row = { ...item, group_id: group, group_size: 2, issue_id: "private" };
  const rows = parseAdminAlertDeliveries({ ...page, items: [item, { ...item, group_id: null, group_size: null }, row] })?.items;
  expect(rows?.[0]).toMatchObject({ groupId: null, groupSize: null });
  expect(rows?.[1]).toMatchObject({ groupId: null, groupSize: null });
  expect(rows?.[2]).toMatchObject({ id, alertId: id, groupId: group, groupSize: 2 });
  expect(JSON.stringify(rows)).not.toContain("private");
  for (const invalid of [
    { group_id: group }, { group_size: 2 }, { group_id: "bad", group_size: 2 },
    ...[null, 1, 2.5, 11, "2"].map(group_size => ({ group_id: group, group_size })),
  ]) {
    expect(parseAdminAlertDeliveries({ ...page, items: [{ ...item, ...invalid }] })).toBeNull();
  }
});
it("restores the delivery filters only from an alert detail", () => {
  const href = adminDetailHref(`/admin/alerts/${id}`, "/admin/alert-deliveries", new URLSearchParams("status=failed&channel=webhook"));
  const params = new URL(href, "https://admin.invalid").searchParams;
  expect(adminReturnHref(params, "/admin/alerts")).toBe("/admin/alert-deliveries?status=failed&channel=webhook");
  expect(adminReturnHref(params, "/admin/users")).toBe("/admin/users");
});
