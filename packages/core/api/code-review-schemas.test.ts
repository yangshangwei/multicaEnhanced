// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  parseTaskCodeReviewFileDiff,
  parseTaskCodeReviewSummary,
} from "./code-review-schemas";

describe("code-review-schemas", () => {
  it("parses a valid task code review summary", () => {
    const parsed = parseTaskCodeReviewSummary(
      {
        available: true,
        task_id: "task-1",
        issue_id: "issue-1",
        execution_mode: "in_place",
        git_branch: "main",
        relative_work_dir: "repo",
        attribution_mode: "in_place_window_net_diff",
        concurrent_edit_detected: true,
        is_final: false,
        total_files: 1,
        total_additions: 12,
        total_deletions: 3,
        truncated: false,
        snapshot_seq: 2,
        repos: [
          {
            repo_path: "backend",
            git_branch: "feat/order",
            total_files: 1,
            total_additions: 12,
            total_deletions: 3,
          },
        ],
        files: [
          {
            id: "file-1",
            repo_path: "backend",
            git_branch: "feat/order",
            path: "src/app.ts",
            status: "modified",
            additions: 12,
            deletions: 3,
            is_binary: false,
            truncated: false,
          },
        ],
      },
      "task-1",
    );

    expect(parsed.available).toBe(true);
    expect(parsed.execution_mode).toBe("in_place");
    expect(parsed.repos).toHaveLength(1);
    expect(parsed.repos[0]?.repo_path).toBe("backend");
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]?.path).toBe("src/app.ts");
    expect(parsed.files[0]?.repo_path).toBe("backend");
  });

  it("falls back safely on malformed summary response", () => {
    const parsed = parseTaskCodeReviewSummary("unexpected-string", "task-fallback");
    expect(parsed.available).toBe(false);
    expect(parsed.task_id).toBe("task-fallback");
    expect(parsed.files).toEqual([]);
  });

  it("falls back safely on malformed file diff response", () => {
    const parsed = parseTaskCodeReviewFileDiff(null, "file-fallback");
    expect(parsed.id).toBe("file-fallback");
    expect(parsed.patch).toBe("");
    expect(parsed.is_binary).toBe(false);
  });
});
