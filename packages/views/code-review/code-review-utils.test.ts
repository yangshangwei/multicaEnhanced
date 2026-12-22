// @vitest-environment node
import { describe, expect, it } from "vitest";
import type {
  TaskCodeReviewComment,
  TaskCodeReviewFileSummary,
  TaskCodeReviewRepoSummary,
} from "@multica/core/types";
import {
  buildChangedRepoSummaries,
  countOpenCommentsByFile,
  fileCommentKey,
  filterReviewFiles,
  getAdjacentCommentedFileKey,
  getAdjacentFileKey,
  groupReviewFiles,
  isActiveTaskStatus,
  splitFilePath,
  statusLetter,
} from "./code-review-utils";

const sampleFiles: TaskCodeReviewFileSummary[] = [
  {
    id: "f1",
    repo_path: "apps/web",
    git_branch: "feat/a",
    path: "src/app/page.tsx",
    status: "modified",
    additions: 10,
    deletions: 2,
    is_binary: false,
    truncated: false,
  },
  {
    id: "f2",
    repo_path: "apps/web",
    path: "src/new-name.ts",
    old_path: "src/legacy.ts",
    status: "renamed",
    additions: 3,
    deletions: 1,
    is_binary: false,
    truncated: false,
  },
  {
    id: "f3",
    repo_path: "server",
    path: "main.go",
    status: "added",
    additions: 20,
    deletions: 0,
    is_binary: false,
    truncated: false,
  },
];

describe("code-review-utils", () => {
  it("detects active task statuses", () => {
    expect(isActiveTaskStatus("queued")).toBe(true);
    expect(isActiveTaskStatus("dispatched")).toBe(true);
    expect(isActiveTaskStatus("waiting_local_directory")).toBe(true);
    expect(isActiveTaskStatus("running")).toBe(true);
    expect(isActiveTaskStatus("completed")).toBe(false);
    expect(isActiveTaskStatus("failed")).toBe(false);
    expect(isActiveTaskStatus("cancelled")).toBe(false);
  });

  it("maps file statuses to single-letter badges with fallback", () => {
    expect(statusLetter("added").letter).toBe("A");
    expect(statusLetter("deleted").letter).toBe("D");
    expect(statusLetter("renamed").letter).toBe("R");
    expect(statusLetter("copied").letter).toBe("C");
    expect(statusLetter("modified").letter).toBe("M");
    expect(statusLetter("unknown_future_status").letter).toBe("M");
  });

  it("splits file paths into basename and directory", () => {
    expect(splitFilePath("README.md")).toEqual({ name: "README.md", dir: "" });
    expect(splitFilePath("src/app/page.tsx")).toEqual({
      name: "page.tsx",
      dir: "src/app",
    });
  });

  it("counts only open comments per repo+file key", () => {
    const comments: TaskCodeReviewComment[] = [
      {
        id: "c1",
        review_id: "r1",
        task_id: "t1",
        repo_path: "apps/web",
        file_path: "src/app/page.tsx",
        side: "new",
        line_number: 10,
        author_id: "u1",
        content: "open 1",
        status: "open",
        created_at: "2026-12-21T00:00:00Z",
        updated_at: "2026-12-21T00:00:00Z",
      },
      {
        id: "c2",
        review_id: "r1",
        task_id: "t1",
        repo_path: "apps/web",
        file_path: "src/app/page.tsx",
        side: "new",
        line_number: 12,
        author_id: "u1",
        content: "resolved",
        status: "resolved",
        created_at: "2026-12-21T00:00:00Z",
        updated_at: "2026-12-21T00:00:00Z",
      },
      {
        id: "c3",
        review_id: "r1",
        task_id: "t1",
        file_path: "README.md",
        side: "new",
        line_number: 1,
        author_id: "u1",
        content: "root open",
        status: "open",
        created_at: "2026-12-21T00:00:00Z",
        updated_at: "2026-12-21T00:00:00Z",
      },
    ];

    const counts = countOpenCommentsByFile(comments);
    expect(counts.get(fileCommentKey("apps/web", "src/app/page.tsx"))).toBe(1);
    expect(counts.get(fileCommentKey(undefined, "README.md"))).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("builds repo summaries, filters by repo/path/old_path, and groups with branch fallback", () => {
    expect(buildChangedRepoSummaries(sampleFiles)).toEqual([
      { repoPath: "apps/web", gitBranch: "feat/a", fileCount: 2 },
      { repoPath: "server", gitBranch: "", fileCount: 1 },
    ]);

    expect(filterReviewFiles(sampleFiles, "legacy", null).map((f) => f.id)).toEqual([
      "f2",
    ]);
    expect(filterReviewFiles(sampleFiles, "", "server").map((f) => f.id)).toEqual([
      "f3",
    ]);
    expect(filterReviewFiles(sampleFiles, "web", null).map((f) => f.id)).toEqual([
      "f1",
      "f2",
    ]);

    const repos: TaskCodeReviewRepoSummary[] = [
      {
        repo_path: "server",
        git_branch: "main-server",
        total_files: 1,
        total_additions: 20,
        total_deletions: 0,
      },
    ];
    const groups = groupReviewFiles(sampleFiles, repos, "fallback-branch");
    expect(groups).toEqual([
      {
        repoPath: "apps/web",
        gitBranch: "feat/a",
        files: [sampleFiles[0], sampleFiles[1]],
        additions: 13,
        deletions: 3,
      },
      {
        repoPath: "server",
        gitBranch: "main-server",
        files: [sampleFiles[2]],
        additions: 20,
        deletions: 0,
      },
    ]);
  });

  it("filters by unviewed and unresolved-comment status and computes keyboard navigation targets", () => {
    const key1 = fileCommentKey("apps/web", "src/app/page.tsx");
    const key2 = fileCommentKey("apps/web", "src/new-name.ts");
    const key3 = fileCommentKey("server", "main.go");
    const viewed = new Set([key1]);
    const openComments = new Map([
      [key2, 1],
      [key3, 2],
    ]);

    expect(
      filterReviewFiles(sampleFiles, "", null, {
        mode: "unviewed",
        viewedKeys: viewed,
        openCommentsByFile: openComments,
      }).map((f) => f.id),
    ).toEqual(["f2", "f3"]);

    expect(
      filterReviewFiles(sampleFiles, "", null, {
        mode: "unresolved",
        viewedKeys: viewed,
        openCommentsByFile: openComments,
      }).map((f) => f.id),
    ).toEqual(["f2", "f3"]);

    expect(getAdjacentFileKey(sampleFiles, key1, 1)).toBe(key2);
    expect(getAdjacentFileKey(sampleFiles, key1, -1)).toBe(key3);
    expect(getAdjacentCommentedFileKey(sampleFiles, key1, openComments, 1)).toBe(key2);
    expect(getAdjacentCommentedFileKey(sampleFiles, key2, openComments, 1)).toBe(key3);
    expect(getAdjacentCommentedFileKey(sampleFiles, key3, openComments, 1)).toBe(key2);
    expect(getAdjacentCommentedFileKey(sampleFiles, key2, openComments, -1)).toBe(key3);
  });
});
