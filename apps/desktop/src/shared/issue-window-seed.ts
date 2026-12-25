export const ISSUE_WINDOW_COLLECT_SEED_CHANNEL = "issue-window:collect-seed";
export const ISSUE_WINDOW_SEED_RESULT_CHANNEL = "issue-window:seed-result";
export const ISSUE_WINDOW_CONSUME_SEED_CHANNEL = "issue-window:consume-seed";

export interface IssueWindowSeedQueryEntry {
  queryKey: readonly unknown[];
  data: unknown;
}

/**
 * Non-sensitive display cache snapshot handed from the main window to a newly
 * opened dedicated issue window via main-process memory (never written to disk,
 * consumed once, and never carrying auth tokens or cookies).
 */
export interface IssueWindowSeedSnapshot {
  user: unknown;
  workspaceSlug?: string;
  workspaceId?: string;
  queries: IssueWindowSeedQueryEntry[];
}
