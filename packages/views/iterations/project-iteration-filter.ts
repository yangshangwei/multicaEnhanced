import type { IssueTableFilters } from "@multica/core/types";

export type ProjectIterationFilter = "all" | "current" | "unplanned" | "planned";

export function projectIterationFilters(
  scope: ProjectIterationFilter,
  activeIterationId: string | null,
  plannedIterationIds: string[],
): Pick<IssueTableFilters, "iteration_ids" | "include_no_iteration"> | undefined {
  switch (scope) {
    case "all":
      return undefined;
    case "current":
      return { iteration_ids: activeIterationId ? [activeIterationId] : [] };
    case "unplanned":
      return { include_no_iteration: true };
    case "planned":
      return { iteration_ids: plannedIterationIds };
  }
}
