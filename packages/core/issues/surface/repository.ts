import type { IssueSurfaceQueryPlan } from "./query-plan";
import { projectGanttIssuesOptions } from "../queries";
import type { IssueTableFilters } from "../../types";

/**
 * Issue surface repository — resolves a {@link IssueSurfaceQueryPlan} to
 * concrete query options. Every list-shaped mode (table, list, board,
 * swimlane) is served by the server-owned Table query channel; the Gantt
 * projection below is the one remaining scoped fetch, and it compiles its
 * assignee-type narrowing from the same plan as everything else.
 */
export function issueSurfaceGanttOptions(
  wsId: string,
  projectId: string,
  plan: IssueSurfaceQueryPlan,
  iterationFilters?: Pick<IssueTableFilters, "iteration_ids" | "include_no_iteration">,
) {
  return projectGanttIssuesOptions(
    wsId,
    projectId,
    plan.queryFilter.assignee_types,
    iterationFilters,
  );
}
