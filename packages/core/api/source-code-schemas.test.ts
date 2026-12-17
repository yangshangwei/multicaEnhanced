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
