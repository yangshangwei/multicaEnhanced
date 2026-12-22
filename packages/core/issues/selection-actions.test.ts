// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "../api";
import { selectionReceiptExecution, selectionWriteWasRejected, selectionCreatePreviewMatches, selectionCommentPreviewMatches } from "./selection-actions";
const target = { target_type: "agent", target_id: "agent", status: "queued", reason_code: "queued", task_id: "task", executing_agent_id: "agent" };
const receipt = { key: "key", state: "recorded", comment_id: "comment", targets: [target] };
describe("selection write results", () => {
  it("does not treat an empty or future receipt as execution evidence", () => {
    expect(selectionReceiptExecution({ ...receipt, targets: [] })).toBe("unconfirmed");
    expect(selectionReceiptExecution({ ...receipt, state: "future" })).toBe("unconfirmed");
    expect(selectionReceiptExecution({ ...receipt, targets: [{ ...target, status: "future" }] })).toBe("unconfirmed");
    expect(selectionReceiptExecution()).toBe("unconfirmed");
  });
  it("separates original admission from observed running", () => {
    expect(selectionReceiptExecution(receipt)).toBe("queued");
    expect(selectionReceiptExecution({ ...receipt, targets: [{ ...target, status: "coalesced" }] })).toBe("accepted");
    expect(selectionReceiptExecution({ ...receipt, targets: [{ ...target, runtime_observation: { status: "running", observed_at: "now" } }] })).toBe("running");
    expect(selectionReceiptExecution({ ...receipt, targets: [{ ...target, status: "blocked" }] })).toBe("blocked");
    expect(selectionReceiptExecution({ ...receipt, targets: [target, { ...target, status: "blocked" }] })).toBe("unconfirmed");
  });
  it("retains unknown results rather than enabling a second write after network/5xx/timeout", () => {
    for (const error of [new Error("lost"), new ApiError("server", 500, "error"), new ApiError("timeout", 408, "timeout")]) expect(selectionWriteWasRejected(error)).toBe(false);
    expect(selectionWriteWasRejected(new ApiError("denied", 403, "Forbidden"))).toBe(true);
    expect(selectionWriteWasRejected(new ApiError("duplicate", 409, "Conflict", { code: "active_duplicate_issue" }))).toBe(true);
  });
});

describe("selection execution preview review", () => {
  it("detects a new squad leader and changed admission while ignoring row order", () => {
    const first = { issue_id: "", agent_id: "leader", source: "squad", handoff_supported: true };
    const second = { ...first, agent_id: "agent" };
    const preview = { triggers: [first, second], total_count: 2 };
    expect(selectionCreatePreviewMatches(preview, { ...preview, triggers: [second, first] })).toBe(true);
    expect(selectionCreatePreviewMatches(preview, { ...preview, triggers: [{ ...first, agent_id: "new-leader" }, second] })).toBe(false);
    expect(selectionCreatePreviewMatches(preview, { ...preview, blocked: [{ issue_id: "", reason_code: "offline" }] })).toBe(false);
    expect(selectionCreatePreviewMatches(undefined, preview)).toBe(false);
  });
  it("detects changed trigger source/reason and newly blocked targets", () => {
    const agent = { id: "leader", name: "Leader", source: "issue_assignee", reason: "assigned" };
    const preview = { agents: [agent] };
    expect(selectionCommentPreviewMatches(preview, { ...preview, blocked: [] })).toBe(true);
    expect(selectionCommentPreviewMatches(preview, { agents: [{ ...agent, source: "mention_squad_leader" }] })).toBe(false);
    expect(selectionCommentPreviewMatches(preview, { agents: [{ ...agent, reason: "different route" }] })).toBe(false);
    expect(selectionCommentPreviewMatches(preview, { ...preview, blocked: [{ target_type: "agent", target_id: "other", status: "blocked", reason_code: "offline" }] })).toBe(false);
  });
});
