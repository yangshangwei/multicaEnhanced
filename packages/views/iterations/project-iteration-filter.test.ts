// @vitest-environment node
import { describe, expect, it } from "vitest";
import { projectIterationFilters, type ProjectIterationFilter } from "./project-iteration-filter";

describe("project iteration task filters", () => {
  const resolve = (scope: ProjectIterationFilter, activeId: string | null, plannedIds: string[]) =>
    projectIterationFilters(scope, activeId, plannedIds);

  it("leaves all project tasks unfiltered", () => {
    expect(resolve("all", "active", ["planned"])).toBeUndefined();
  });

  it("restricts the current scope to the active iteration", () => {
    expect(resolve("current", "active", ["planned"])).toEqual({ iteration_ids: ["active"] });
  });

  it("treats a missing active iteration as an explicit empty scope", () => {
    expect(resolve("current", null, ["planned"])).toEqual({ iteration_ids: [] });
  });

  it("includes all planned iteration IDs and preserves an empty catalogue", () => {
    expect(resolve("planned", "active", ["planned-a", "planned-b"])).toEqual({ iteration_ids: ["planned-a", "planned-b"] });
    expect(resolve("planned", "active", [])).toEqual({ iteration_ids: [] });
  });

  it("selects tasks with no iteration", () => {
    expect(resolve("unplanned", "active", ["planned"])).toEqual({ include_no_iteration: true });
  });
});
