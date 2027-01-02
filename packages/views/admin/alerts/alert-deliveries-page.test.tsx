import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider } from "../../navigation";
import en from "../../locales/en/admin.json";
import zh from "../../locales/zh-Hans/admin.json";
import { AdminAlertDeliveriesPage } from "./alert-deliveries-page";

const state = vi.hoisted(() => ({ channels: [] as string[], invalid: [] as string[], error: false, silenced: false, grouped: false, escalation: false }));
const id = "11111111-1111-4111-8111-111111111111";
const groupId = "22222222-2222-4222-8222-222222222222";
const at = "2027-01-01T00:00:00Z";
const scheduledAt = "2027-01-01T00:15:00Z";
vi.mock("@multica/core/admin", async original => ({ ...await original<typeof import("@multica/core/admin")>(),
  useAdminAlertDeliveries: () => ({ isPending: false, isError: state.error, refetch: vi.fn(), data: {
    channels: state.channels, invalidChannels: state.invalid, asOf: at, window: { timezone: "UTC" },
    dataQuality: "complete", nextCursor: null, escalationMinutes: state.escalation ? 15 : null,
    items: [{ id, alertId: id, channel: "webhook", event: "opened", rule: "queue_timeout", severity: "warning", observedAt: at, status: "queued", attempts: 1, errorCode: "rate_limited", retryAt: at, finishedAt: null,
      silencedUntil: state.silenced ? "2027-01-01T01:00:00Z" : null,
      ...state.escalation ? { channel: "escalation", event: "escalated", attempts: 0, scheduledAt, errorCode: null, retryAt: null } : {},
      ...state.grouped ? { groupId, groupSize: 2 } : {} },
    ...state.silenced ? [{ id: "suppressed", alertId: id, channel: "webhook", event: "recovered", rule: "queue_timeout", severity: "warning",
      observedAt: at, status: "suppressed", attempts: 0, finishedAt: at }] : []],
  } }),
}));
beforeEach(() => { state.channels = []; state.invalid = []; state.error = false; state.silenced = false; state.grouped = false; state.escalation = false; });
function mount(locale: "en" | "zh-Hans" = "en") {
  render(<I18nProvider locale={locale} resources={{ en: { admin: en }, "zh-Hans": { admin: zh } }}>
    <NavigationProvider value={{ pathname: "/admin/alert-deliveries", searchParams: new URLSearchParams("status=queued"), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: p => p }}>
      <AdminAlertDeliveriesPage />
    </NavigationProvider>
  </I18nProvider>);
}
it("does not promise a retry when delivery is disabled", () => {
  state.invalid = ["email"];
  mount();
  expect(screen.getByRole("alert")).toHaveTextContent(en.deliveries.invalid);
  expect(screen.getByText(en.deliveries.off)).toBeVisible();
  expect(screen.getByText(en.deliveries.paused)).toBeVisible();
  expect(screen.queryByText(/Next retry/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Grouped notification|Group ID/)).not.toBeInTheDocument();
});
it.each([
  ["en", en, "Grouped notification · 2 events"],
  ["zh-Hans", zh, "合并通知 · 2 条事件"],
] as const)("keeps the group and individual delivery traceable in %s", (locale, copy, caption) => {
  state.channels = ["webhook"];
  state.grouped = true;
  mount(locale);
  expect(screen.getByText(caption)).toBeVisible();
  expect(screen.getByRole("link", { name: new RegExp(copy.deliveries.events.opened) }).getAttribute("href")).toContain(`/admin/alerts/${id}`);
  fireEvent.click(screen.getByText(copy.identity.details));
  expect(screen.getByText(copy.deliveries.groupId)).toBeVisible();
  expect(screen.getByText(groupId)).toBeVisible();
  expect(screen.getByText(copy.deliveries.eventId)).toBeVisible();
  expect(screen.getAllByText(id)).toHaveLength(2);
});
it("links a retry to its alert in the current language", () => {
  state.channels = ["webhook"];
  mount("zh-Hans");
  expect(screen.getByText(zh.deliveries.errors.rate_limited)).toBeVisible();
  expect(screen.getByText(/下次重试/)).toBeVisible();
  const link = screen.getByRole("link", { name: /产生告警/ });
  expect(link.getAttribute("href")).toContain(`/admin/alerts/${id}`);
  expect(link.getAttribute("href")).toContain("return_to=");
});
it("withholds cached delivery configuration when a read fails", () => {
  state.channels = ["webhook"];
  state.error = true;
  mount();
  expect(screen.getByRole("alert")).toHaveTextContent(en.observability.error);
  expect(screen.queryByText(/Enabled channels/)).not.toBeInTheDocument();
});
it("distinguishes paused retries from a suppressed notification and offers the status filter", () => {
  state.channels = ["webhook"];
  state.silenced = true;
  mount("zh-Hans");
  expect(screen.getByText(/静默至/).querySelector("time")).toHaveAttribute("datetime", "2027-01-01T01:00:00Z");
  expect(screen.queryByText(/下次重试/)).not.toBeInTheDocument();
  expect(screen.getByRole("option", { name: "已抑制" })).toHaveValue("suppressed");
  expect(screen.getByText("已抑制", { selector: "li *" })).toBeVisible();
});
it.each([
  ["en", "On-call webhook", "Escalation", "Scheduled escalation", /15 min/],
  ["zh-Hans", "值班 Webhook", "值班升级", "计划升级时间", /15 分钟/],
] as const)("shows the on-call filter and schedule in %s", (locale, channel, event, schedule, delay) => {
  state.channels = ["escalation"];
  state.escalation = true;
  mount(locale);
  expect(screen.getByText(delay)).toBeVisible();
  expect(screen.getByRole("option", { name: channel })).toHaveValue("escalation");
  expect(screen.getByRole("link", { name: new RegExp(event) })).toBeVisible();
  expect(screen.getByText(new RegExp(schedule)).querySelector("time")).toHaveAttribute("datetime", scheduledAt);
});
it("shows the silence deadline instead of promising a scheduled escalation", () => {
  state.channels = ["escalation"];
  state.escalation = true;
  state.silenced = true;
  mount("zh-Hans");
  expect(screen.getByText(/静默至/)).toBeVisible();
  expect(screen.queryByText(/计划升级时间/)).not.toBeInTheDocument();
});
