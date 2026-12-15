// @vitest-environment node
import { describe, expect, it } from "vitest";
import { issueSidebarBounds } from "./use-issue-sidebar-width";

describe("issue sidebar sizing", () => {
  it.each([
    [490, 245, 245, 245],
    [680, 260, 340, 340],
    [768, 260, 288, 288],
    [960, 260, 480, 480],
    [1120, 260, 640, 640],
    [1360, 260, 816, 880],
    [1600, 260, 960, 1120],
  ])("keeps the issue readable at %i px", (width, min, wide, max) => {
    expect(issueSidebarBounds(width)).toEqual({
      sidebar: min, content: width - max, wide, max,
    });
  });
});
