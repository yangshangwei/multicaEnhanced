// @vitest-environment node
import { describe, expect, it } from "vitest";
import { adminRelatedHref, adminDetailHref, adminListParams, adminReturnHref, adminInstantInput, normalizeAdminFilters, validateAdminFilters } from "./view-params";

const now = new Date("2026-10-04T11:30:00Z");
const fields = (values: Record<string, string>) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return form;
};

describe("administration filter boundaries", () => {
  it("normalizes native date/time input in UTC without altering explicit offsets", () => {
    const params = normalizeAdminFilters(fields({ time_from: "2026-10-02T09:02", time_to: "2026-10-03T10:00:00+08:00", q: "  audit  " }));
    expect(params.get("time_from")).toBe("2026-10-02T09:02:00Z");
    expect(params.get("time_to")).toBe("2026-10-03T10:00:00+08:00");
    expect(params.get("q")).toBe("audit");
    expect(adminInstantInput("2026-10-02T09:02:00+08:00")).toBe("2026-10-02T01:02:00");
  });
  it("includes an entire selected historical final date and caps today's end at now", () => {
    const past = normalizeAdminFilters(fields({ time_from: "2026-10-02", time_to: "2026-10-02" }), { dateOnly: true, now });
    expect(past.get("time_from")).toBe("2026-10-02T00:00:00.000Z");
    expect(past.get("time_to")).toBe("2026-10-03T00:00:00.000Z");
    expect(validateAdminFilters(past, { now })).toEqual({});
    const today = normalizeAdminFilters(fields({ time_from: "2026-10-04", time_to: "2026-10-04" }), { dateOnly: true, now });
    expect(today.get("time_to")).toBe(now.toISOString());
    expect(validateAdminFilters(today, { now })).toEqual({});
  });
  it.each([
    ["time_from", "2026-02-30T00:00:00Z", "invalidTime"],
    ["time_from", "2026-10-01", "invalidTime"],
    ["timezone", "Mars/Phobos", "invalidTimezone"],
    ["timezone", "Local", "invalidTimezone"],
    ["workspace_id", "abc", "invalidId"],
    ["model", "gpt 4", "invalidModel"],
    ["model", "/fast", "invalidModel"],
    ["model", "a".repeat(129), "tooLong"],
    ["q", "a".repeat(129), "tooLong"],
    ["time_to", "2026-10-06T00:00:00Z", "futureTime"],
  ])("identifies invalid %s at its field", (name, value, code) => {
    expect(validateAdminFilters(new URLSearchParams({ [name]: value }), { now })[name]).toBe(code);
  });
  it("accepts the same model identifiers as a ranked drilldown", () => {
    for (const model of ["family/fast+1", "v2.0_model@host:latest~1-2", "x".repeat(128)]) {
      expect(validateAdminFilters(new URLSearchParams({ model }), { now })).toEqual({});
    }
  });
  it("does not coerce an impossible calendar day into another date", () => {
    const params = normalizeAdminFilters(fields({ time_from: "2026-02-30" }), { dateOnly: true, now });
    expect(validateAdminFilters(params, { now }).time_from).toBe("invalidTime");
  });
  it("enforces the server's UTF-8 byte limit for Chinese and supplementary characters", () => {
    expect(validateAdminFilters(new URLSearchParams({ q: "中".repeat(42) }), { now })).toEqual({});
    expect(validateAdminFilters(new URLSearchParams({ q: "中".repeat(43) }), { now }).q).toBe("tooLong");
    expect(validateAdminFilters(new URLSearchParams({ q: "𠀀".repeat(32) }), { now })).toEqual({});
    expect(validateAdminFilters(new URLSearchParams({ q: "𠀀".repeat(33) }), { now }).q).toBe("tooLong");
  });
  it.each([["PST", "America/Los_Angeles"], ["asia/shanghai", "Asia/Shanghai"], ["utc", "UTC"]])("normalizes the accepted timezone %s to a server-readable name", (input, canonical) => {
    const params = normalizeAdminFilters(fields({ timezone: input }));
    expect(params.get("timezone")).toBe(canonical);
    expect(validateAdminFilters(params, { now })).toEqual({});
  });
  it("checks order and the exact 31-day ceiling, with no ceiling for account directories", () => {
    const params = new URLSearchParams({ time_from: "2026-10-02T00:00:00Z", time_to: "2026-10-02T00:00:00Z" });
    expect(validateAdminFilters(params, { now }).time_to).toBe("invalidRange");
    params.set("time_from", "2026-09-01T00:00:00Z");
    expect(validateAdminFilters(params, { now })).toEqual({});
    params.set("time_from", "2026-08-31T23:59:59Z");
    expect(validateAdminFilters(params, { now }).time_from).toBe("rangeTooLong");
    expect(validateAdminFilters(params, { now, maxWindowDays: null })).toEqual({});
  });
  it("allows empty/current-state filters, UTC, and canonical UUIDs", () => {
    expect(validateAdminFilters(new URLSearchParams("state_scope=current&timezone=UTC&workspace_id=a0000000-0000-4000-8000-000000000001"), { now })).toEqual({});
  });
});

describe("administration list/detail context", () => {
  it("retains the full list query and selected zone", () => {
    const params = new URLSearchParams("status=running&timezone=Asia%2FShanghai&cursor=pinned");
    const detail = new URL(adminDetailHref("/admin/tasks/id", "/admin/tasks", params), "https://example.test");
    expect(detail.searchParams.get("timezone")).toBe("Asia/Shanghai");
    expect(adminReturnHref(detail.searchParams, "/admin/tasks")).toBe(`/admin/tasks?${params}`);
  });
  it("forwards a detail page's list filters with its own selected zone", () => {
    const params = new URLSearchParams({ timezone: "Asia/Shanghai", return_to: "/admin/tasks?status=running&timezone=UTC" });
    expect(adminListParams(params, "/admin/tasks").toString()).toBe("status=running&timezone=Asia%2FShanghai");
    expect(adminListParams(new URLSearchParams({ return_to: "https://evil.test/admin/tasks?status=running" }), "/admin/tasks").toString()).toBe("");
    expect(adminListParams(new URLSearchParams({ return_to: "/admin/audit?phase=applied" }), "/admin/tasks").toString()).toBe("");
  });
  it("preserves the administrator directory for user details", () => {
    expect(adminReturnHref(new URLSearchParams({ return_to: "/admin/administrators?role=super_admin" }), "/admin/users")).toBe("/admin/administrators?role=super_admin");
  });
  it.each(["https://evil.test/admin/tasks", "//evil.test/admin/tasks", "/admin/users", "/admin/tasks/other", "/admin/tasks/../users", "/admin/tasks\\evil"])("rejects an unrelated or external return target %s", (target) => {
    expect(adminReturnHref(new URLSearchParams({ return_to: target }), "/admin/tasks")).toBe("/admin/tasks");
  });
});

describe("related administrative objects", () => {
  const alert = "/admin/alerts/00000000-0000-4000-8000-000000000001";
  const tasks = "/admin/tasks";
  const execution = tasks + "/00000000-0000-4000-8000-000000000002";
  const installation = "/admin/installations/00000000-0000-4000-8000-000000000003";
  const parse = (path: string) => new URL(path, "https://example.test");
  it.each([execution, installation])("returns from %s to the alert and its exact list", (detail) => {
    const list = new URLSearchParams("status=open&cursor=page2&timezone=Asia%2FShanghai");
    const original = adminDetailHref(alert, "/admin/alerts", list);
    const related = parse(adminRelatedHref(detail, alert, parse(original).searchParams));
    expect(related.searchParams.get("timezone")).toBe("Asia/Shanghai");
    const restored = adminReturnHref(related.searchParams, detail.slice(0, detail.lastIndexOf("/")));
    expect(restored).toBe(original);
    expect(adminReturnHref(parse(restored).searchParams, "/admin/alerts")).toBe("/admin/alerts?" + list);
    expect(adminListParams(related.searchParams, tasks).toString()).toBe("timezone=Asia%2FShanghai");
  });
  it("preserves the originating device through a filtered directory and execution detail", () => {
    const directory = parse(adminRelatedHref(tasks, installation, new URLSearchParams("timezone=UTC"), { runtime_id: "runtime" }));
    const detail = parse(adminDetailHref(execution, tasks, directory.searchParams));
    expect(adminReturnHref(detail.searchParams, tasks)).toBe(directory.pathname + directory.search);
    expect(adminReturnHref(directory.searchParams, tasks)).toBe(installation + "?timezone=UTC");
  });
  it.each([alert + "/../tasks", alert + "%2F..", "/admin/alerts/not-id", "//x.invalid" + alert,
    alert + "?return_to=https%3A%2F%2Fevil.test", alert + "?return_to=%2Fadmin%2Fsettings", alert + "#fragment",
    alert + "\t", "/admin/login", "/admin/tasks?return_to=%2Fadmin%2Ftasks%2Fother",
  ])("rejects untrusted related paths %s", (target) => {
    expect(adminReturnHref(new URLSearchParams({ return_to: target }), tasks)).toBe(tasks);
  });
});

describe("agent directory return paths", () => {
  const agent = "/admin/agents/00000000-0000-4000-8000-000000000001";
  const alert = "/admin/alerts/00000000-0000-4000-8000-000000000002";
  const parse = (path: string) => new URL(path, "https://example.test").searchParams;

  it("preserves a filtered directory and pinned window through related details", () => {
    const list = new URLSearchParams("q=Helper&cursor=page2&timezone=UTC");
    const detail = adminRelatedHref(agent, "/admin/agents", list, { time_from: "start", time_to: "end" });
    for (const destination of ["/admin/tasks", "/admin/alerts", "/admin/installations"]) {
      const related = adminRelatedHref(destination, agent, parse(detail));
      expect(adminReturnHref(parse(related), destination)).toBe(detail);
    }
    expect(adminReturnHref(parse(detail), "/admin/agents")).toBe("/admin/agents?" + list);
    const fromAlert = adminRelatedHref(agent, alert, new URLSearchParams("timezone=UTC"));
    expect(adminReturnHref(parse(fromAlert), "/admin/agents")).toBe(alert + "?timezone=UTC");
  });

  it("rejects untrusted, repeated, unrelated and deeply nested return paths", () => {
    for (const target of ["/admin/alerts", "/admin/settings", alert + "/../admin", alert + "?return_to=a&return_to=b",
      "https://example.test" + alert, "/admin/agents?return_to=/admin/agents?return_to=/admin/agents?return_to=/admin/agents?return_to=/admin/agents"]) {
      expect(adminReturnHref(new URLSearchParams({ return_to: target }), "/admin/agents")).toBe("/admin/agents");
    }
    expect(adminReturnHref(new URLSearchParams([["return_to", alert], ["return_to", alert]]), "/admin/agents")).toBe("/admin/agents");
    expect(adminReturnHref(new URLSearchParams({ return_to: agent }), "/admin/users")).toBe("/admin/users");
  });
});
