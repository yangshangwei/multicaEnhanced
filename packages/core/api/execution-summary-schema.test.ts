import { describe, expect, it } from "vitest";
import { parseIssueExecutionSummaries } from "./execution-summary-schema";

describe("parseIssueExecutionSummaries", () => {
  it("parses valid single and squad summary payloads", () => {
    const parsed = parseIssueExecutionSummaries([
      {
        issue_id: "issue-1",
        mode: "squad",
        status: "running",
        attention: "rework",
        total_duration_ms: 862000,
        stage_index: 2,
        stage_total: 4,
        squad_id: "sq-1",
        squad_name: "Feature Squad",
        rework_count: 1,
        active_round: 2,
        roles: [
          { agent_id: "a-1", role_label: "PM", status: "done", duration_ms: 60000 },
          { agent_id: "a-2", role_label: "Dev", status: "active", duration_ms: 120000 },
        ],
      },
    ]);

    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.mode).toBe("squad");
    expect(parsed[0]?.roles).toHaveLength(2);
  });

  it("falls back to an empty array on malformed non-array payloads", () => {
    expect(parseIssueExecutionSummaries({ broken: true })).toEqual([]);
    expect(parseIssueExecutionSummaries(null)).toEqual([]);
  });

  it("recovers optional/unknown fields cleanly for forward compatibility", () => {
    const parsed = parseIssueExecutionSummaries([
      {
        issue_id: "issue-2",
        mode: "future_mode",
        status: "running",
        attention: "future_attention",
        total_duration_ms: -5,
        stage_index: -1,
        stage_total: 0,
      },
    ]);

    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.total_duration_ms).toBe(0);
    expect(parsed[0]?.stage_index).toBe(0);
    expect(parsed[0]?.stage_total).toBe(4);
  });
});
