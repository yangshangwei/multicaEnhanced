import type { IssueScope } from "@multica/core/issues/surface/scope";
import type { CreateIssueRequest, IssueTableFilters } from "@multica/core/types";
import type { ViewMode } from "@multica/core/issues/stores/view-store";
import type { ReactNode } from "react";

export type IssueCreateDefaults = Partial<
  Omit<
    CreateIssueRequest,
    "assignee_type" | "assignee_id" | "parent_issue_id" | "project_id"
  >
> & {
  assignee_type?: CreateIssueRequest["assignee_type"] | null;
  assignee_id?: string | null;
  parent_issue_id?: string | null;
  /** Display-only context for the create dialog while the parent query loads. */
  parent_issue_identifier?: string;
  project_id?: string | null;
};

export type IssueSurfaceMode = Extract<
  ViewMode,
  "board" | "list" | "table" | "swimlane" | "gantt"
>;

export interface IssueSurfaceProps {
  scope: IssueScope;
  modes: IssueSurfaceMode[];
  surfaceKey?: string;
  createDefaults?: IssueCreateDefaults;
  /** Defaults for unconstrained creation; explicit scope, view and action choices win. */
  fallbackCreateDefaults?: IssueCreateDefaults;
  /** Server-owned membership search; a change callback controls all view modes. */
  search?: string;
  onSearchChange?: (query: string) => void;
  /** Additional server-owned filters supplied by the enclosing product scope. */
  queryFilters?: Pick<IssueTableFilters, "iteration_ids" | "include_no_iteration">;
  /** Product-specific filter control rendered beside the shared issue controls. */
  scopeFilter?: ReactNode;
  /** Product-specific scope summary rendered above the shared issue controls. */
  scopeSummary?: ReactNode;
  /** Clears the enclosing scope filter from the shared filtered-empty recovery action. */
  onClearScopeFilter?: () => void;
}
