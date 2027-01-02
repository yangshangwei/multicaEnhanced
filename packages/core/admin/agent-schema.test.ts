// @vitest-environment node
import { expect, it } from "vitest";
import { parseAdminAgentDetail, parseAdminAgents } from "./agent-schema";

const id = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const window = { time_from: "2027-01-01T00:00:00Z", time_to: "2027-01-02T00:00:00Z", timezone: "Asia/Shanghai" };
const envelope = { scope: workspaceId, as_of: window.time_to, window, data_quality: "complete" };
const usage = {
  total_tokens: 30, input_tokens: 10, output_tokens: 20, cache_read_tokens: 0, cache_write_tokens: 0,
  reported_tasks: 2, missing_tasks: 1, unpriced_tasks: 1, reported_cost_usd_ticks: "0",
};
const row = {
  id, workspace_id: workspaceId, archived: false, completed: 1, failed: 1, cancelled: 1, success_rate: 0.5,
  run_seconds: { p50: 0, p95: 5, samples: 2 }, usage,
  last_failure: { id, completed_at: window.time_from, code: "idle_watchdog" },
};
const detail = (patch: Record<string, unknown>) => parseAdminAgentDetail({ ...envelope, agent: { ...row, ...patch } });

it("keeps restricted rows and strips unprojected content on both read paths", () => {
  const page = parseAdminAgents({ ...envelope, items: [{ ...row, instructions: "PRIVATE" }], next_cursor: "signed" });
  expect(page).toMatchObject({ scope: workspaceId, asOf: envelope.as_of, nextCursor: "signed", items: [{
    id, name: null, workspaceName: null, workspaceSlug: null, model: null, runtimeId: null, installationId: null,
    successRate: 0.5, runSeconds: { p50: 0 }, usage: { reportedTasks: 2, missingTasks: 1, unpricedTasks: 1, reportedCostUsdTicks: "0" },
    lastFailure: { id, completedAt: window.time_from, code: "idle_watchdog" },
  }] });
  expect(JSON.stringify(page)).not.toContain("PRIVATE");
  const agent = detail({ name: "Helper", workspace_name: "Ops", workspace_slug: "ops-east", model: "gpt-5",
    runtime_id: id, runtime_label: "Builder", provider: "codex", installation_id: workspaceId, runtime_config: "PRIVATE",
    usage: { ...usage, reported_cost_usd_ticks: "90071992547409921" } })?.agent;
  expect(agent).toMatchObject({ name: "Helper", workspaceSlug: "ops-east", runtimeLabel: "Builder", provider: "codex",
    installationId: workspaceId, usage: { reportedCostUsdTicks: "90071992547409921" } });
  expect(JSON.stringify(agent)).not.toContain("PRIVATE");
});

it("distinguishes no samples and missing reports from reported zeros", () => {
  const empty = { completed: 0, failed: 0, last_failure: null, success_rate: null, run_seconds: { samples: 0, p50: null, p95: null } };
  const missing = { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, total_tokens: null,
    reported_tasks: 0, missing_tasks: 1, unpriced_tasks: 0, reported_cost_usd_ticks: null };
  expect(detail({ ...empty, usage: missing })?.agent).toMatchObject({ successRate: null, runSeconds: { p50: null }, usage: { totalTokens: null } });
  expect(detail({ ...empty, usage: { ...usage, total_tokens: 0, input_tokens: 0, output_tokens: 0, missing_tasks: 0,
    reported_tasks: 1, unpriced_tasks: 0 } })?.agent.usage).toMatchObject({ totalTokens: 0, reportedCostUsdTicks: "0" });
  expect(detail({ ...empty, usage: missing, success_rate: 0 })).toBeNull();
  expect(detail({ ...empty, usage: { ...missing, total_tokens: 0 } })).toBeNull();
});

it("omits unavailable or unsafe links and defaults unknown diagnostic labels", () => {
  for (const workspace_slug of ["admin", "..", "unsafe/slug", "https://other.invalid"]) {
    expect(detail({ workspace_slug })?.agent.workspaceSlug).toBeNull();
  }
  expect(detail({ archived: true, runtime_id: id, runtime_label: "Alias", installation_id: id, provider: "codex" })?.agent)
    .toMatchObject({ runtimeId: null, runtimeLabel: null, installationId: null, provider: null });
  expect(detail({ installation_id: id, runtime_label: "Alias", model: "bad model", last_failure: { ...row.last_failure, code: "PRIVATE error" } })?.agent)
    .toMatchObject({ installationId: null, runtimeLabel: null, model: null, lastFailure: { code: "unknown" } });
  expect(parseAdminAgents({ ...envelope, items: [], data_quality: "new" })?.dataQuality).toBe("unknown");
});

it("rejects malformed identities, counters, clocks and cost values", () => {
  for (const patch of [{ id: "wrong" }, { workspace_id: "" }, { archived: "false" }, { completed: -1 },
    { cancelled: 1.5 }, { failed: Number.MAX_SAFE_INTEGER + 1 }, { success_rate: 2 }, { run_seconds: { p50: 0, p95: 1, samples: 0 } },
    { last_failure: { ...row.last_failure, completed_at: "later" } }, { usage: { ...usage, unpriced_tasks: 3 } },
    { usage: { ...usage, reported_cost_usd_ticks: 0 } }]) {
    expect(detail(patch)).toBeNull();
    expect(parseAdminAgents({ ...envelope, items: [{ ...row, ...patch }] })).toBeNull();
  }
  expect(parseAdminAgents({ ...envelope, scope: "other", items: [] })).toBeNull();
  expect(parseAdminAgentDetail({ ...envelope, agent: row, window: { ...window, time_to: window.time_from } })).toBeNull();
});
