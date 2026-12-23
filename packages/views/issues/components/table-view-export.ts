import {
  propertyIdFromViewKey,
  type TableColumnKey,
} from "@multica/core/issues/stores/view-store";
import type {
  Issue,
  IssueProperty,
  IssuePropertyValue,
  Project,
} from "@multica/core/types";
import {
  actorRefsFromValue,
  formatActorRef,
  isActorPropertyType,
} from "@multica/core/types";
import type { ChildProgress } from "./list-row";
import { buildIssueTableCsv } from "./table-view-model";

export type TableExportColumn = {
  key: TableColumnKey;
};

export type TableExportLookupNeeds = {
  projects: boolean;
  childProgress: boolean;
  actors: boolean;
};

export type IssueTableExportContext = {
  propertyById: ReadonlyMap<string, IssueProperty>;
  projectMap: ReadonlyMap<string, Project>;
  childProgressMap: ReadonlyMap<string, ChildProgress>;
  getActorName: (actorType: string, actorId: string) => string;
  getStatusLabel: (status: string) => string;
  getPriorityLabel: (priority: Issue["priority"]) => string;
  getColumnLabel: (key: TableColumnKey) => string;
};

/** Format a custom-property value for tabular CSV export.
 *
 * Actor values are "<kind>:<uuid>" references; without a resolver they would
 * export as raw ids, so callers that can export an actor column pass one. */
export function formatPropertyExportValue(
  property: IssueProperty,
  value: IssuePropertyValue | undefined,
  getActorName?: (type: string, id: string) => string,
): string {
  if (value === undefined) return "";
  const options = property.config.options ?? [];
  if (property.type === "select") {
    return options.find((option) => option.id === value)?.name ?? "";
  }
  if (property.type === "multi_select") {
    const ids = Array.isArray(value) ? value : [];
    return options
      .filter((option) => ids.includes(option.id))
      .map((option) => option.name)
      .join(", ");
  }
  if (isActorPropertyType(property.type)) {
    return actorRefsFromValue(value)
      .map((ref) =>
        getActorName
          ? getActorName(ref.kind, ref.id)
          : formatActorRef(ref.kind, ref.id),
      )
      .join(", ");
  }
  return String(value);
}

export function needsPropertyCatalogForExport(
  columns: readonly TableExportColumn[],
): boolean {
  return columns.some((column) => propertyIdFromViewKey(column.key) !== null);
}

/** Resolve configured columns against the fetched property catalog — only a
 * property definition that is genuinely gone (archived/deleted) drops out. */
export function resolveExportColumns<T extends TableExportColumn>(
  columns: readonly T[],
  propertyById: ReadonlyMap<string, IssueProperty>,
): T[] {
  return columns.filter((column) => {
    const propertyId = propertyIdFromViewKey(column.key);
    return !propertyId || propertyById.has(propertyId);
  });
}

export function getExportLookupNeeds(
  columns: readonly TableExportColumn[],
  propertyById: ReadonlyMap<string, IssueProperty>,
): TableExportLookupNeeds {
  let projects = false;
  let childProgress = false;
  let actors = false;

  for (const column of columns) {
    if (column.key === "project") projects = true;
    if (column.key === "child_progress") childProgress = true;
    if (column.key === "assignee" || column.key === "creator") {
      actors = true;
    } else {
      const propertyId = propertyIdFromViewKey(column.key);
      const property = propertyId ? propertyById.get(propertyId) : undefined;
      if (property && isActorPropertyType(property.type)) {
        actors = true;
      }
    }
  }

  return { projects, childProgress, actors };
}

export function formatIssueExportCell(
  issue: Issue,
  columnKey: TableColumnKey,
  context: Omit<IssueTableExportContext, "getColumnLabel">,
): string {
  const propertyId = propertyIdFromViewKey(columnKey);
  if (propertyId) {
    const property = context.propertyById.get(propertyId);
    return property
      ? formatPropertyExportValue(
          property,
          issue.properties[propertyId],
          context.getActorName,
        )
      : "";
  }

  switch (columnKey) {
    case "title":
      return issue.title;
    case "identifier":
      return issue.identifier;
    case "status":
      return context.getStatusLabel(issue.status);
    case "priority":
      return context.getPriorityLabel(issue.priority);
    case "assignee":
      return issue.assignee_type && issue.assignee_id
        ? context.getActorName(issue.assignee_type, issue.assignee_id)
        : "";
    case "labels":
      return issue.labels?.map((label) => label.name).join(", ") ?? "";
    case "project":
      return issue.project_id
        ? (context.projectMap.get(issue.project_id)?.title ?? "")
        : "";
    case "start_date":
    case "due_date":
      return issue[columnKey] ?? "";
    case "created_at":
    case "updated_at":
      return issue[columnKey];
    case "child_progress": {
      const progress = context.childProgressMap.get(issue.id);
      return progress ? `${progress.done}/${progress.total}` : "";
    }
    case "creator":
      return context.getActorName(issue.creator_type, issue.creator_id);
  }
  return "";
}

export function buildIssueTableExportCsv(
  issues: readonly Issue[],
  columns: readonly TableExportColumn[],
  context: IssueTableExportContext,
): string {
  const headers = columns.map((column) => {
    const propertyId = propertyIdFromViewKey(column.key);
    if (propertyId) return context.propertyById.get(propertyId)?.name ?? "";
    return context.getColumnLabel(column.key);
  });
  const rows = issues.map((issue) =>
    columns.map((column) => formatIssueExportCell(issue, column.key, context)),
  );
  return buildIssueTableCsv(headers, rows);
}

export function buildExportFilename(
  mode: "all" | "selected",
  now: Date = new Date(),
): string {
  const prefix = mode === "all" ? "issues" : "issues-selected";
  return `${prefix}-${now.toISOString().slice(0, 10)}.csv`;
}

export function downloadIssueTableCsv(
  csv: string,
  mode: "all" | "selected",
  now: Date = new Date(),
): void {
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = buildExportFilename(mode, now);
  anchor.click();
  URL.revokeObjectURL(url);
}
