// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  parseIssueSourceSelection,
  parseSourceFileContent,
  parseSourceGitBranchesResponse,
  parseSourceGitCommitsResponse,
  parseSourceGitDiff,
  parseSourceInspection,
  parseSourceSearchResponse,
  parseSourceTreeResponse,
} from "./source-code-schemas";

describe("source API compatibility", () => {
  it("keeps malformed or unavailable resources closed", () => {
    expect(parseSourceInspection(null, "bound")).toMatchObject({ resource_id: "bound", availability: "error" });
    expect(parseSourceInspection({ resource_id: "bound", kind: "github_repo", availability: "future" }, "bound").availability).toBe("error");
    expect(() => parseSourceInspection({ resource_id: "other", kind: "github_repo", availability: "accessible" }, "bound")).toThrow();
  });

  it("distinguishes an empty file from missing content or a response for a different file", () => {
    expect(parseSourceFileContent({ path: "README", content: "" }, "README").content).toBe("");
    expect(() => parseSourceFileContent({ path: "README", content: 123 }, "README")).toThrow();
    expect(() => parseSourceFileContent({ path: "other", content: "unrelated" }, "README")).toThrow();
  });

  it("defaults missing collections without inventing files or revisions", () => {
    expect(parseSourceTreeResponse(null, "src")).toEqual({ path: "src", entries: [], truncated: false });
    expect(parseSourceTreeResponse({ entries: [{ name: "bad" }] }).entries).toEqual([]);
    expect(parseSourceSearchResponse(false, "main")).toMatchObject({ query: "main", matches: [] });
    expect(
      parseSourceSearchResponse({
        query: "needle",
        mode: "content",
        ref_note: "default_branch_only",
        truncated: false,
        matches: [
          {
            path: "src/app.ts",
            name: "app.ts",
            kind: "file",
            line: 12,
            preview: "const needle = 1;",
            match_start: 6,
            match_end: 12,
          },
          {
            path: "src/weird.ts",
            name: "weird.ts",
            kind: "file",
            line: -3,
            match_start: "bad",
            match_end: -1,
          },
        ],
      }),
    ).toEqual({
      query: "needle",
      mode: "content",
      ref_note: "default_branch_only",
      truncated: false,
      matches: [
        {
          path: "src/app.ts",
          name: "app.ts",
          kind: "file",
          line: 12,
          preview: "const needle = 1;",
          match_start: 6,
          match_end: 12,
        },
        {
          path: "src/weird.ts",
          name: "weird.ts",
          kind: "file",
          line: undefined,
          preview: undefined,
          match_start: undefined,
          match_end: undefined,
        },
      ],
    });
    expect(
      parseSourceSearchResponse({ query: "q", mode: "future_mode", ref_note: "future_note", matches: [] }),
    ).toEqual({
      query: "q",
      mode: undefined,
      ref_note: undefined,
      matches: [],
      truncated: false,
    });
    expect(parseSourceGitBranchesResponse({ branches: 1 }).branches).toEqual([]);
    expect(parseSourceGitCommitsResponse({ commits: [null] }).commits).toEqual([]);
    expect(parseSourceGitDiff({ files: "missing" }).files).toEqual([]);
  });

  it("uses only a valid review path and resource as a navigation hint", () => {
    expect(parseIssueSourceSelection(null)).toBeNull();
    expect(parseIssueSourceSelection({ resource_id: "r", path: [] })).toBeNull();
    const hint = { resource_id: "r", repo_path: "apps/ui", path: "App.tsx", ref: "feature/sidebar" };
    expect(parseIssueSourceSelection({ ...hint, future: true })).toEqual(hint);
  });
});
