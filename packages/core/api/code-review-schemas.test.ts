// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  parseCreateOrUpdateTaskCodeReviewPRResponse,
  parseTaskCodeReviewComment,
  parseTaskCodeReviewFileDiff,
  parseTaskCodeReviewPRContext,
  parseTaskCodeReviewRounds,
  parseTaskCodeReviewSubmitResult,
  parseTaskCodeReviewSummary,
} from "./code-review-schemas";

describe("code-review-schemas", () => {
  it("parses a valid task code review summary with comments and submissions", () => {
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
        review_status: "changes_requested",
        reviewed_by: "user-1",
        reviewed_by_name: "Alice",
        review_summary: "Fix nil check",
        open_comment_count: 1,
        total_comment_count: 1,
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
        comments: [
          {
            id: "comment-1",
            review_id: "review-1",
            task_id: "task-1",
            repo_path: "backend",
            file_path: "src/app.ts",
            side: "new",
            line_number: 42,
            author_id: "user-1",
            author_name: "Alice",
            content: "Guard null input",
            status: "open",
            created_at: "2026-12-20T00:00:00Z",
            updated_at: "2026-12-20T00:00:00Z",
          },
        ],
        submissions: [
          {
            id: "sub-1",
            review_id: "review-1",
            task_id: "task-1",
            reviewer_id: "user-1",
            reviewer_name: "Alice",
            verdict: "changes_requested",
            summary: "Fix nil check",
            comment_count: 1,
            issue_comment_id: "ic-1",
            dispatch_requested: true,
            created_at: "2026-12-20T00:01:00Z",
          },
        ],
      },
      "task-1",
    );

    expect(parsed.available).toBe(true);
    expect(parsed.execution_mode).toBe("in_place");
    expect(parsed.review_status).toBe("changes_requested");
    expect(parsed.open_comment_count).toBe(1);
    expect(parsed.repos).toHaveLength(1);
    expect(parsed.repos[0]?.repo_path).toBe("backend");
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]?.path).toBe("src/app.ts");
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.comments?.[0]?.line_number).toBe(42);
    expect(parsed.submissions).toHaveLength(1);
    expect(parsed.submissions?.[0]?.issue_comment_id).toBe("ic-1");
  });

  it("remains compatible with older summaries omitting interactive review fields", () => {
    const parsed = parseTaskCodeReviewSummary(
      {
        available: true,
        task_id: "task-legacy",
        concurrent_edit_detected: false,
        is_final: true,
        total_files: 0,
        total_additions: 0,
        total_deletions: 0,
        truncated: false,
        snapshot_seq: 1,
        repos: [],
        files: [],
      },
      "task-legacy",
    );

    expect(parsed.available).toBe(true);
    expect(parsed.comments).toEqual([]);
    expect(parsed.submissions).toEqual([]);
  });

  it("falls back safely on malformed summary response", () => {
    const parsed = parseTaskCodeReviewSummary("unexpected-string", "task-fallback");
    expect(parsed.available).toBe(false);
    expect(parsed.task_id).toBe("task-fallback");
    expect(parsed.files).toEqual([]);
    expect(parsed.comments).toEqual([]);
    expect(parsed.submissions).toEqual([]);
  });

  it("falls back safely on malformed file diff response", () => {
    const parsed = parseTaskCodeReviewFileDiff(null, "file-fallback");
    expect(parsed.id).toBe("file-fallback");
    expect(parsed.patch).toBe("");
    expect(parsed.is_binary).toBe(false);
  });

  it("parses comment and submit result and falls back safely on malformed payloads", () => {
    const comment = parseTaskCodeReviewComment(null, "task-x");
    expect(comment.task_id).toBe("task-x");
    expect(comment.side).toBe("new");
    expect(comment.status).toBe("open");

    const submit = parseTaskCodeReviewSubmitResult(
      {
        submission: {
          id: "sub-1",
          review_id: "rev-1",
          task_id: "task-1",
          reviewer_id: "user-1",
          verdict: "changes_requested",
          comment_count: 2,
          dispatch_requested: true,
          created_at: "2026-12-20T00:00:00Z",
        },
        review_status: "changes_requested",
        issue_comment_id: "comment-99",
        dispatched_comment_ids: ["c-1", "c-2"],
        trigger_outcomes: [
          { target_type: "agent", target_id: "ag-1", status: "queued" },
          "malformed-entry",
        ],
      },
      "task-1",
    );
    expect(submit.review_status).toBe("changes_requested");
    expect(submit.issue_comment_id).toBe("comment-99");
    expect(submit.dispatched_comment_ids).toEqual(["c-1", "c-2"]);
    expect(submit.trigger_outcomes).toHaveLength(1);
    expect(submit.trigger_outcomes?.[0]?.status).toBe("queued");

    const malformedSubmit = parseTaskCodeReviewSubmitResult("bad", "task-fallback");
    expect(malformedSubmit.review_status).toBe("pending");
    expect(malformedSubmit.dispatched_comment_ids).toEqual([]);
  });

  it("parses multi-round interdiff fields and code review rounds with safe fallback", () => {
    const summary = parseTaskCodeReviewSummary(
      {
        available: true,
        task_id: "task-2",
        diff_scope: "interdiff",
        round_total_files: 1,
        round_total_additions: 4,
        round_total_deletions: 1,
        previous_reviewed_task_id: "task-1",
        interdiff_continuity: "exact_multi_round",
        interdiff_available: true,
        interdiff_total_files: 2,
        interdiff_total_additions: 7,
        interdiff_total_deletions: 1,
        cumulative_available: true,
        cumulative_total_files: 3,
        cumulative_total_additions: 15,
        cumulative_total_deletions: 2,
        total_files: 2,
        total_additions: 7,
        total_deletions: 1,
        repos: [],
        files: [],
      },
      "task-2",
    );
    expect(summary.diff_scope).toBe("interdiff");
    expect(summary.interdiff_available).toBe(true);
    expect(summary.interdiff_continuity).toBe("exact_multi_round");
    expect(summary.cumulative_available).toBe(true);
    expect(summary.cumulative_total_files).toBe(3);

    const rounds = parseTaskCodeReviewRounds(
      {
        issue_id: "issue-1",
        rounds: [
          {
            round_number: 1,
            task_id: "task-1",
            available: true,
            is_final: true,
            review_status: "changes_requested",
            total_files: 1,
            total_additions: 10,
            total_deletions: 0,
            interdiff_available: false,
            cumulative_available: false,
            open_comment_count: 1,
            total_comment_count: 1,
            submissions: [],
          },
          {
            round_number: 2,
            task_id: "task-2",
            available: true,
            is_final: true,
            review_status: "pending",
            total_files: 1,
            total_additions: 4,
            total_deletions: 1,
            interdiff_available: true,
            interdiff_continuity: "exact_adjacent",
            interdiff_total_files: 1,
            interdiff_total_additions: 4,
            interdiff_total_deletions: 1,
            cumulative_available: true,
            cumulative_total_files: 2,
            cumulative_total_additions: 14,
            cumulative_total_deletions: 1,
            previous_reviewed_task_id: "task-1",
            open_comment_count: 0,
            total_comment_count: 0,
            submissions: [],
          },
        ],
        open_comments: [
          {
            id: "c-1",
            review_id: "rev-1",
            task_id: "task-1",
            file_path: "a.go",
            side: "new",
            line_number: 3,
            author_id: "u-1",
            content: "Fix nil",
            status: "open",
            created_at: "2026-12-20T00:00:00Z",
            updated_at: "2026-12-20T00:00:00Z",
          },
        ],
      },
      "issue-1",
    );
    expect(rounds.rounds).toHaveLength(2);
    expect(rounds.rounds[1]?.interdiff_continuity).toBe("exact_adjacent");
    expect(rounds.open_comments).toHaveLength(1);

    const malformedRounds = parseTaskCodeReviewRounds(42, "issue-fallback");
    expect(malformedRounds.issue_id).toBe("issue-fallback");
    expect(malformedRounds.rounds).toEqual([]);
    expect(malformedRounds.open_comments).toEqual([]);
  });

  it("parses PR context and create/update PR response with safe fallback", () => {
    const ctx = parseTaskCodeReviewPRContext({
      provider: "github",
      remote_url: "https://github.com/acme/web.git",
      repo_label: "acme/web",
      branch_name: "agent/fix-1",
      base_branch: "main",
      default_branch: "main",
      branches: ["main", "develop"],
      branch_pushed: false,
      can_push_from_daemon: true,
      credentials_configured: true,
      suggested_title: "MUL-12: Fix login race",
      suggested_body: "Fixes login race.",
      review_summary_snippet: "## Code Review Summary\n- Approved",
      existing_pr: {
        provider: "github",
        number: 42,
        title: "MUL-12: Fix login race",
        state: "open",
        draft: true,
        html_url: "https://github.com/acme/web/pull/42",
        base_branch: "main",
        head_branch: "agent/fix-1",
      },
    });
    expect(ctx.provider).toBe("github");
    expect(ctx.repo_label).toBe("acme/web");
    expect(ctx.branches).toEqual(["main", "develop"]);
    expect(ctx.existing_pr?.number).toBe(42);
    expect(ctx.existing_pr?.draft).toBe(true);

    const malformedCtx = parseTaskCodeReviewPRContext("invalid");
    expect(malformedCtx.provider).toBe("unsupported");
    expect(malformedCtx.branches).toEqual([]);
    expect(malformedCtx.credentials_configured).toBe(false);

    const created = parseCreateOrUpdateTaskCodeReviewPRResponse({
      action: "created",
      pushed: true,
      head_sha: "abc123",
      pull_request: {
        provider: "gitlab",
        number: 7,
        title: "Fix MR",
        state: "open",
        draft: false,
        html_url: "https://gitlab.example.com/group/app/-/merge_requests/7",
      },
    });
    expect(created.action).toBe("created");
    expect(created.pushed).toBe(true);
    expect(created.pull_request.number).toBe(7);

    const malformedResp = parseCreateOrUpdateTaskCodeReviewPRResponse(null);
    expect(malformedResp.action).toBe("created");
    expect(malformedResp.pull_request.number).toBe(0);
  });
});
