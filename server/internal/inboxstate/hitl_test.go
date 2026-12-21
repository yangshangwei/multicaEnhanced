package inboxstate

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

func TestHITLCriticalSourcesWakeSnoozeAndDedup(t *testing.T) {
	f := newStateFixture(t)
	ctx := context.Background()

	runtimeID := f.fx.Runtime(t, "HITL state runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "codex",
	})
	agentID := f.fx.Agent(t, "HITL state agent", runtimeID, testutil.Cols{
		"runtime_mode": "local",
	})

	// Seed an active item so the issue group can be snoozed.
	seed, err := Deliver(ctx, f.pool, f.params("new_comment", []byte(`{}`)))
	if err != nil || !seed.Created {
		t.Fatalf("seed delivery: created=%v err=%v", seed.Created, err)
	}

	snoozeGroup := func() {
		t.Helper()
		tx, beginErr := f.pool.Begin(ctx)
		if beginErr != nil {
			t.Fatalf("begin snooze tx: %v", beginErr)
		}
		defer tx.Rollback(ctx)
		g := Group{
			WorkspaceID:   util.MustParseUUID(f.workspace),
			RecipientType: "member",
			RecipientID:   util.MustParseUUID(f.user),
			Kind:          "issue",
			ID:            util.MustParseUUID(f.issue),
		}
		state, lockErr := Lock(ctx, tx, g)
		if lockErr != nil {
			t.Fatalf("lock group: %v", lockErr)
		}
		if snoozeErr := Snooze(ctx, tx, &state, time.Now().UTC().Add(time.Hour), state.Revision); snoozeErr != nil {
			t.Fatalf("snooze group: %v", snoozeErr)
		}
		if commitErr := tx.Commit(ctx); commitErr != nil {
			t.Fatalf("commit snooze: %v", commitErr)
		}
	}

	t.Run("review_requested wakes snooze and deduplicates", func(t *testing.T) {
		// Pre-existing final review created before snooze should be baselined.
		preTaskID := f.fx.Task(t, agentID, testutil.Cols{
			"runtime_id": runtimeID,
			"issue_id":   f.issue,
			"status":     "completed",
		})
		f.fx.Insert(t, "task_code_review", testutil.Cols{
			"workspace_id":     f.workspace,
			"task_id":          preTaskID,
			"issue_id":         f.issue,
			"execution_mode":   "worktree",
			"attribution_mode": "isolated_worktree",
			"is_final":         true,
			"total_files":      1,
			"review_status":    "pending",
		})
		t.Cleanup(func() {
			_, _ = f.pool.Exec(ctx, `DELETE FROM task_code_review WHERE workspace_id = $1`, f.workspace)
		})

		snoozeGroup()

		// Delivering for the pre-existing baselined review must not wake snooze.
		preDetails, _ := json.Marshal(map[string]string{"task_id": preTaskID})
		preOut, deliverErr := Deliver(ctx, f.pool, f.params("review_requested", preDetails))
		if deliverErr != nil {
			t.Fatalf("deliver baselined review_requested: %v", deliverErr)
		}
		if preOut.Created {
			t.Fatalf("expected baselined review_requested to be skipped, got created=%v", preOut.Created)
		}

		// A new final review created after snooze must wake the group.
		newTaskID := f.fx.Task(t, agentID, testutil.Cols{
			"runtime_id": runtimeID,
			"issue_id":   f.issue,
			"status":     "completed",
		})
		f.fx.Insert(t, "task_code_review", testutil.Cols{
			"workspace_id":     f.workspace,
			"task_id":          newTaskID,
			"issue_id":         f.issue,
			"execution_mode":   "worktree",
			"attribution_mode": "isolated_worktree",
			"is_final":         true,
			"total_files":      2,
			"review_status":    "pending",
		})
		newDetails, _ := json.Marshal(map[string]string{"task_id": newTaskID})
		out, deliverErr := Deliver(ctx, f.pool, f.params("review_requested", newDetails))
		if deliverErr != nil {
			t.Fatalf("deliver new review_requested: %v", deliverErr)
		}
		if !out.Created || out.Suppressed || out.State.SnoozedUntil.Valid {
			t.Fatalf("expected review_requested to wake snooze, got %+v", out)
		}
		if out.State.ReminderReason.String != "review_requested" {
			t.Fatalf("reminder_reason = %q, want review_requested", out.State.ReminderReason.String)
		}

		// Re-delivering the same task review must be deduplicated.
		dup, deliverErr := Deliver(ctx, f.pool, f.params("review_requested", newDetails))
		if deliverErr != nil {
			t.Fatalf("duplicate review_requested: %v", deliverErr)
		}
		if dup.Created {
			t.Fatalf("expected duplicate review_requested to be ignored")
		}
	})

	t.Run("fork_decision_required wakes snooze and deduplicates", func(t *testing.T) {
		rootTaskID := f.fx.Task(t, agentID, testutil.Cols{
			"runtime_id":            runtimeID,
			"issue_id":              f.issue,
			"status":                "completed",
			"branch_adoption_state": "candidate",
		})
		f.fx.Exec(t, `UPDATE agent_task_queue SET fork_root_task_id = $1 WHERE id = $1`, rootTaskID)

		snoozeGroup()

		forkTaskID := f.fx.Task(t, agentID, testutil.Cols{
			"runtime_id":            runtimeID,
			"issue_id":              f.issue,
			"status":                "completed",
			"fork_root_task_id":     rootTaskID,
			"branch_adoption_state": "candidate",
		})
		details, _ := json.Marshal(map[string]string{"task_id": forkTaskID})
		out, deliverErr := Deliver(ctx, f.pool, f.params("fork_decision_required", details))
		if deliverErr != nil {
			t.Fatalf("deliver fork_decision_required: %v", deliverErr)
		}
		if !out.Created || out.Suppressed || out.State.SnoozedUntil.Valid {
			t.Fatalf("expected fork_decision_required to wake snooze, got %+v", out)
		}
		if out.State.ReminderReason.String != "fork_decision_required" {
			t.Fatalf("reminder_reason = %q, want fork_decision_required", out.State.ReminderReason.String)
		}

		dup, deliverErr := Deliver(ctx, f.pool, f.params("fork_decision_required", details))
		if deliverErr != nil {
			t.Fatalf("duplicate fork_decision_required: %v", deliverErr)
		}
		if dup.Created {
			t.Fatalf("expected duplicate fork_decision_required to be ignored")
		}
	})

	t.Run("agent_approval_required wakes snooze and deduplicates", func(t *testing.T) {
		snoozeGroup()

		approvalID := uuid.NewString()
		f.fx.Insert(t, "agent_approval_request", testutil.Cols{
			"id":           approvalID,
			"workspace_id": f.workspace,
			"agent_id":     agentID,
			"issue_id":     f.issue,
			"risk_class":   "production_release",
			"summary":      "Deploy v2 to production",
			"status":       "pending",
		})
		t.Cleanup(func() {
			_, _ = f.pool.Exec(ctx, `DELETE FROM agent_approval_request WHERE id = $1`, approvalID)
		})

		details, _ := json.Marshal(map[string]string{"approval_id": approvalID})
		params := db.CreateInboxItemParams{
			ID:            dbid.NewV7(),
			WorkspaceID:   util.MustParseUUID(f.workspace),
			RecipientType: "member",
			RecipientID:   util.MustParseUUID(f.user),
			IssueID:       util.MustParseUUID(f.issue),
			Type:          "agent_approval_required",
			Severity:      "action_required",
			Title:         "Approval required",
			Details:       details,
		}
		out, deliverErr := Deliver(ctx, f.pool, params)
		if deliverErr != nil {
			t.Fatalf("deliver agent_approval_required: %v", deliverErr)
		}
		if !out.Created || out.Suppressed || out.State.SnoozedUntil.Valid {
			t.Fatalf("expected agent_approval_required to wake snooze, got %+v", out)
		}
		if out.State.ReminderReason.String != "agent_approval_required" {
			t.Fatalf("reminder_reason = %q, want agent_approval_required", out.State.ReminderReason.String)
		}

		params.ID = dbid.NewV7()
		dup, deliverErr := Deliver(ctx, f.pool, params)
		if deliverErr != nil {
			t.Fatalf("duplicate agent_approval_required: %v", deliverErr)
		}
		if dup.Created {
			t.Fatalf("expected duplicate agent_approval_required to be ignored")
		}
	})
}
