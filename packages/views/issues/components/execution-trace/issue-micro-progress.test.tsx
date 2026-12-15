// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueExecutionSummary } from "@multica/core/types";
import { issueExecutionSummaryKeys } from "@multica/core/agents/queries";
import { renderWithI18n } from "../../../test/i18n";

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
  useOptionalWorkspaceId: () => "ws-1",
}));

import { IssueMicroProgress } from "./issue-micro-progress";

function renderWithSummaries(
  summaries: IssueExecutionSummary[],
  ui: React.ReactElement,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(issueExecutionSummaryKeys.list("ws-1"), summaries);
  return renderWithI18n(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("IssueMicroProgress", () => {
  it("renders board squad rework strip with role dots and rework copy", () => {
    const nowIso = new Date().toISOString();
    renderWithSummaries(
      [
        {
          issue_id: "issue-squad",
          mode: "squad",
          status: "running",
          attention: "rework",
          started_at: nowIso,
          last_activity_at: nowIso,
          total_duration_ms: 862_000,
          active_agent_id: "a-dev",
          active_agent_name: "Implementer",
          active_role_label: "Implementer",
          stage_index: 2,
          stage_total: 4,
          squad_id: "sq-1",
          squad_name: "Feature Squad",
          rework_count: 1,
          active_round: 2,
          roles: [
            { agent_id: "a-pm", role_label: "PM", status: "done", duration_ms: 72_000 },
            { agent_id: "a-arch", role_label: "Architect", status: "skipped", duration_ms: 0 },
            { agent_id: "a-dev", role_label: "Implementer", status: "active", duration_ms: 198_000 },
            { agent_id: "a-rev", role_label: "Reviewer", status: "returned", duration_ms: 108_000 },
          ],
        },
      ],
      <IssueMicroProgress issueId="issue-squad" variant="board" />,
    );

    const strip = screen.getByTestId("issue-micro-progress-board");
    expect(strip.textContent).toContain("Implementer · rework #2");
    expect(strip.textContent).toContain("14:22");
  });

  it("renders list-row escalation and stalled single-agent warning", () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    renderWithSummaries(
      [
        {
          issue_id: "issue-esc",
          mode: "squad",
          status: "running",
          attention: "rework_limit",
          started_at: fiveMinAgo,
          last_activity_at: new Date().toISOString(),
          total_duration_ms: 1_200_000,
          stage_index: 1,
          stage_total: 4,
          squad_id: "sq-1",
          squad_name: "Feature Squad",
          rework_count: 2,
          roles: [
            { agent_id: "a-dev", role_label: "Dev", status: "active", duration_ms: 600_000 },
            { agent_id: "a-rev", role_label: "Reviewer", status: "returned", duration_ms: 600_000 },
          ],
        },
        {
          issue_id: "issue-stalled",
          mode: "single",
          status: "running",
          attention: "none",
          started_at: fiveMinAgo,
          last_activity_at: fiveMinAgo,
          total_duration_ms: 300_000,
          active_agent_id: "a-1",
          active_agent_name: "Codex",
          stage_index: 2,
          stage_total: 4,
          stage_kind: "verify",
          current_action: "pnpm test",
        },
      ],
      <>
        <IssueMicroProgress issueId="issue-esc" variant="list" />
        <IssueMicroProgress issueId="issue-stalled" variant="list" />
      </>,
    );

    const pills = screen.getAllByTestId("issue-micro-progress-list");
    expect(pills[0]?.textContent).toContain("Returned 2x · needs human");
    expect(pills[1]?.textContent).toContain("Quiet");
  });

  it("falls back cleanly when no summary exists for the issue", () => {
    renderWithSummaries(
      [],
      <IssueMicroProgress
        issueId="issue-quiet"
        variant="list"
        fallback={<span data-testid="legacy-fallback">Working</span>}
      />,
    );

    expect(screen.getByTestId("legacy-fallback")).toBeTruthy();
    expect(screen.queryByTestId("issue-micro-progress-list")).toBeNull();
  });
});
