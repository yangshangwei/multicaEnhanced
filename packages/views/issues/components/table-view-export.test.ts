// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Issue, IssueProperty, Project } from "@multica/core/types";
import type { TableColumnKey } from "@multica/core/issues/stores/view-store";
import {
  buildExportFilename,
  buildIssueTableExportCsv,
  formatPropertyExportValue,
  getExportLookupNeeds,
  needsPropertyCatalogForExport,
  resolveExportColumns,
} from "./table-view-export";

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "issue-1",
    workspace_id: "ws-1",
    number: 1,
    identifier: "MUL-1",
    title: "Ship table modularization",
    description: null,
    status: "in_progress",
    priority: "high",
    assignee_type: "member",
    assignee_id: "member-1",
    creator_type: "agent",
    creator_id: "agent-1",
    parent_issue_id: null,
    project_id: "proj-1",
    position: 1,
    stage: null,
    start_date: "2026-04-01",
    due_date: "2026-04-10",
    labels: [
      {
        id: "l1",
        name: "perf",
        color: "#00aa00",
        workspace_id: "ws-1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "l2",
        name: "ui",
        color: "#0000aa",
        workspace_id: "ws-1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    metadata: {},
    properties: {},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function makeProperty(
  id: string,
  type: IssueProperty["type"],
  overrides: Partial<IssueProperty> = {},
): IssueProperty {
  return {
    id,
    workspace_id: "ws-1",
    name: `Prop ${id}`,
    type,
    config: {},
    position: 0,
    archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("table-view-export", () => {
  it("formats select, multi_select, actor, and scalar custom properties", () => {
    const selectProp = makeProperty("env", "select", {
      config: {
        options: [
          { id: "opt-prod", name: "Production", color: "#ff0000" },
          { id: "opt-stg", name: "Staging", color: "#00ff00" },
        ],
      },
    });
    const multiProp = makeProperty("tags", "multi_select", {
      config: {
        options: [
          { id: "a", name: "Alpha", color: "#111111" },
          { id: "b", name: "Beta", color: "#222222" },
        ],
      },
    });
    const actorProp = makeProperty("owner", "actor");
    const numberProp = makeProperty("points", "number");

    expect(formatPropertyExportValue(selectProp, undefined)).toBe("");
    expect(formatPropertyExportValue(selectProp, "opt-prod")).toBe("Production");
    expect(formatPropertyExportValue(selectProp, "missing")).toBe("");
    expect(formatPropertyExportValue(multiProp, ["a", "b"])).toBe("Alpha, Beta");
    expect(
      formatPropertyExportValue(
        actorProp,
        "member:member-1",
        (kind, id) => `${kind.toUpperCase()}(${id})`,
      ),
    ).toBe("MEMBER(member-1)");
    expect(formatPropertyExportValue(actorProp, "member:member-1")).toBe(
      "member:member-1",
    );
    expect(formatPropertyExportValue(numberProp, 8)).toBe("8");
  });

  it("detects property catalog and lookup needs accurately", () => {
    const actorProp = makeProperty("reviewer", "multi_actor");
    const textProp = makeProperty("notes", "text");
    const propertyById = new Map<string, IssueProperty>([
      [actorProp.id, actorProp],
      [textProp.id, textProp],
    ]);

    expect(needsPropertyCatalogForExport([{ key: "title" }, { key: "status" }])).toBe(
      false,
    );
    expect(
      needsPropertyCatalogForExport([{ key: "title" }, { key: "property:notes" }]),
    ).toBe(true);

    const resolved = resolveExportColumns(
      [
        { key: "title" as TableColumnKey },
        { key: "property:reviewer" as TableColumnKey },
        { key: "property:deleted" as TableColumnKey },
      ],
      propertyById,
    );
    expect(resolved.map((c) => c.key)).toEqual(["title", "property:reviewer"]);

    expect(
      getExportLookupNeeds(
        [{ key: "title" }, { key: "project" }, { key: "child_progress" }],
        propertyById,
      ),
    ).toEqual({ projects: true, childProgress: true, actors: false });

    expect(
      getExportLookupNeeds([{ key: "property:reviewer" }], propertyById),
    ).toEqual({ projects: false, childProgress: false, actors: true });

    expect(
      getExportLookupNeeds([{ key: "creator" }], propertyById),
    ).toEqual({ projects: false, childProgress: false, actors: true });
  });

  it("builds CSV across system and custom columns with formula neutralization", () => {
    const envProp = makeProperty("env", "select", {
      name: "Environment",
      config: { options: [{ id: "prod", name: "Prod", color: "#000000" }] },
    });
    const propertyById = new Map([[envProp.id, envProp]]);
    const projectMap = new Map<string, Project>([
      [
        "proj-1",
        {
          id: "proj-1",
          workspace_id: "ws-1",
          title: "Core Platform",
          icon: null,
          description: null,
          status: "in_progress",
          priority: "medium",
          lead_type: null,
          lead_id: null,
          start_date: null,
          due_date: null,
          issue_count: 1,
          done_count: 0,
          resource_count: 0,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    ]);
    const childProgressMap = new Map([["issue-1", { done: 2, total: 5 }]]);
    const issue = makeIssue({
      title: "=HYPERLINK(\"bad\")",
      properties: { env: "prod" },
    });

    const csv = buildIssueTableExportCsv(
      [issue],
      [
        { key: "identifier" },
        { key: "title" },
        { key: "status" },
        { key: "priority" },
        { key: "assignee" },
        { key: "labels" },
        { key: "project" },
        { key: "start_date" },
        { key: "due_date" },
        { key: "child_progress" },
        { key: "creator" },
        { key: "property:env" },
      ],
      {
        propertyById,
        projectMap,
        childProgressMap,
        getActorName: (_type, id) =>
          id === "member-1" ? "Alice" : id === "agent-1" ? "Bot" : id,
        getStatusLabel: (status) => `Status:${status}`,
        getPriorityLabel: (priority) => `Prio:${priority}`,
        getColumnLabel: (key) => key.toUpperCase(),
      },
    );

    const [headerLine, rowLine] = csv.split("\r\n");
    expect(headerLine).toBe(
      "IDENTIFIER,TITLE,STATUS,PRIORITY,ASSIGNEE,LABELS,PROJECT,START_DATE,DUE_DATE,CHILD_PROGRESS,CREATOR,Environment",
    );
    expect(rowLine).toBe(
      'MUL-1,"\'=HYPERLINK(""bad"")",Status:in_progress,Prio:high,Alice,"perf, ui",Core Platform,2026-04-01,2026-04-10,2/5,Bot,Prod',
    );
  });

  it("formats mode-specific UTC date export filenames", () => {
    const fixedDate = new Date("2026-12-23T15:30:00.000Z");
    expect(buildExportFilename("all", fixedDate)).toBe("issues-2026-12-23.csv");
    expect(buildExportFilename("selected", fixedDate)).toBe(
      "issues-selected-2026-12-23.csv",
    );
  });
});
