package service

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func openAuditServicePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		t.Skip("requires DATABASE_URL")
	}
	pool, err := pgxpool.New(context.Background(), dbURL)
	if err != nil {
		t.Fatalf("pgxpool.New: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func seedAuditUser(t *testing.T, pool *pgxpool.Pool) pgtype.UUID {
	t.Helper()
	id := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	email := "audit-" + uuid.NewString()[:8] + "@test.local"
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO "user" (id, name, email) VALUES ($1, 'Audit User', $2)`,
		id, email,
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM knowledge_document WHERE owner_user_id = $1`, id)
		_, _ = pool.Exec(context.Background(), `DELETE FROM knowledge_folder WHERE owner_user_id = $1`, id)
		_, _ = pool.Exec(context.Background(), `DELETE FROM "user" WHERE id = $1`, id)
	})
	return id
}

func TestPersonalKnowledge_MergeDraftGuardsAndValidation(t *testing.T) {
	pool := openAuditServicePool(t)
	ctx := context.Background()
	queries := db.New(pool)
	svc := NewPersonalKnowledgeService(queries, pool, nil, nil)

	ownerID := seedAuditUser(t, pool)

	activeA, err := svc.CreateDocument(ctx, CreateDocumentInput{
		OwnerUserID: ownerID,
		Kind:        KnowledgeKindNote,
		Title:       "Active A",
		Content:     "Body A",
		Status:      KnowledgeStatusActive,
	})
	if err != nil {
		t.Fatalf("CreateDocument A: %v", err)
	}
	activeB, err := svc.CreateDocument(ctx, CreateDocumentInput{
		OwnerUserID: ownerID,
		Kind:        KnowledgeKindNote,
		Title:       "Active B",
		Content:     "Body B",
		Status:      KnowledgeStatusActive,
	})
	if err != nil {
		t.Fatalf("CreateDocument B: %v", err)
	}

	// 6a: MergeDraft must reject merging an active document and must not delete it.
	if _, err := svc.MergeDraft(ctx, MergeDraftInput{
		OwnerUserID: ownerID,
		DraftID:     activeA.ID,
		TargetDocID: activeB.ID,
	}); !errors.Is(err, ErrKnowledgeValidation) {
		t.Fatalf("MergeDraft(active -> active) err = %v, want ErrKnowledgeValidation", err)
	}
	if _, err := svc.GetDocument(ctx, ownerID, activeA.ID); err != nil {
		t.Fatalf("active document A should still exist after rejected merge: %v", err)
	}

	// 6a(ii): MergeDraft clears suggested_target_doc_id pointers to the consumed draft.
	draft1, err := svc.CreateDocument(ctx, CreateDocumentInput{
		OwnerUserID: ownerID,
		Kind:        KnowledgeKindNote,
		Title:       "Draft 1",
		Content:     "Draft body 1",
		Status:      KnowledgeStatusDraft,
	})
	if err != nil {
		t.Fatalf("CreateDocument draft1: %v", err)
	}
	draft2, err := svc.CreateDocument(ctx, CreateDocumentInput{
		OwnerUserID:        ownerID,
		Kind:               KnowledgeKindNote,
		Title:              "Draft 2 pointing to Draft 1",
		Content:            "Draft body 2",
		Status:             KnowledgeStatusDraft,
		SuggestedAction:    KnowledgeActionMerge,
		SuggestedTargetDoc: draft1.ID,
	})
	if err != nil {
		t.Fatalf("CreateDocument draft2: %v", err)
	}
	if _, err := svc.MergeDraft(ctx, MergeDraftInput{
		OwnerUserID: ownerID,
		DraftID:     draft1.ID,
		TargetDocID: activeB.ID,
	}); err != nil {
		t.Fatalf("MergeDraft(draft1 -> activeB): %v", err)
	}
	reloadedDraft2, err := svc.GetDocument(ctx, ownerID, draft2.ID)
	if err != nil {
		t.Fatalf("GetDocument draft2: %v", err)
	}
	if reloadedDraft2.SuggestedTargetDocID.Valid {
		t.Fatalf("expected draft2.SuggestedTargetDocID to be cleared after draft1 merged, got %v", reloadedDraft2.SuggestedTargetDocID)
	}

	// 6c: Invalid enums and unknown suggested_target_doc_id return ErrKnowledgeValidation (400), not DB 500.
	invalidCases := []struct {
		name string
		in   CreateDocumentInput
	}{
		{
			name: "invalid origin",
			in:   CreateDocumentInput{OwnerUserID: ownerID, Title: "T", Origin: "bogus"},
		},
		{
			name: "invalid source_type",
			in:   CreateDocumentInput{OwnerUserID: ownerID, Title: "T", SourceType: "bogus"},
		},
		{
			name: "invalid suggested_action",
			in:   CreateDocumentInput{OwnerUserID: ownerID, Title: "T", SuggestedAction: "bogus"},
		},
		{
			name: "unknown suggested_target_doc_id",
			in: CreateDocumentInput{
				OwnerUserID:        ownerID,
				Title:              "T",
				SuggestedTargetDoc: pgtype.UUID{Bytes: uuid.New(), Valid: true},
			},
		},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := svc.CreateDocument(ctx, tc.in); !errors.Is(err, ErrKnowledgeValidation) {
				t.Fatalf("CreateDocument(%s) err = %v, want ErrKnowledgeValidation", tc.name, err)
			}
		})
	}
}

func TestPersonalKnowledge_LoadSourceMaterialRejectsGroupChatAndCrossWorkspaceReview(t *testing.T) {
	pool := openAuditServicePool(t)
	ctx := context.Background()
	queries := db.New(pool)
	svc := NewPersonalKnowledgeService(queries, pool, nil, nil)

	ownerID := seedAuditUser(t, pool)
	wsA := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	wsB := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	slugA := "audit-ws-a-" + uuid.NewString()[:8]
	slugB := "audit-ws-b-" + uuid.NewString()[:8]
	if _, err := pool.Exec(ctx, `INSERT INTO workspace (id, name, slug, issue_prefix) VALUES ($1, 'WS A', $2, 'WSA'), ($3, 'WS B', $4, 'WSB')`, wsA, slugA, wsB, slugB); err != nil {
		t.Fatalf("insert workspaces: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO member (id, workspace_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, 'member'), (gen_random_uuid(), $3, $2, 'member')`, wsA, ownerID, wsB); err != nil {
		t.Fatalf("insert members: %v", err)
	}
	rtID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	agentID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO agent_runtime (id, workspace_id, daemon_id, name, runtime_mode, provider, status, owner_id) VALUES ($1, $2, 'd-audit', 'RT', 'local', 'claude', 'online', $3)`, rtID, wsA, ownerID); err != nil {
		t.Fatalf("insert runtime: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO agent (id, workspace_id, name, runtime_mode, runtime_id, owner_id, visibility, permission_mode) VALUES ($1, $2, 'Agent A', 'local', $3, $4, 'workspace', 'public_to')`, agentID, wsA, rtID, ownerID); err != nil {
		t.Fatalf("insert agent: %v", err)
	}

	// 1) Group IM chat session must be rejected by loadChatSourceMaterialFromSession.
	groupSessID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO chat_session (id, workspace_id, agent_id, creator_id, title, explicitly_created_at) VALUES ($1, $2, $3, $4, 'Group Chat', now())`, groupSessID, wsA, agentID, ownerID); err != nil {
		t.Fatalf("insert group chat session: %v", err)
	}
	installID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO channel_chat_session_binding (id, installation_id, channel_type, channel_chat_id, chat_type, chat_session_id) VALUES (gen_random_uuid(), $1, 'slack', 'C-GROUP-1', 'group', $2)`, installID, groupSessID); err != nil {
		t.Fatalf("insert group channel binding: %v", err)
	}

	// 2) Intro system chat session must be rejected.
	introSessID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO chat_session (id, workspace_id, agent_id, creator_id, title, is_agent_intro, explicitly_created_at) VALUES ($1, $2, $3, $4, 'Intro', true, now())`, introSessID, wsA, agentID, ownerID); err != nil {
		t.Fatalf("insert intro chat session: %v", err)
	}

	// 3) Cross-workspace issue referenced by task_code_review must be rejected.
	foreignIssueID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO issue (id, workspace_id, title, status, priority, creator_type, creator_id, number) VALUES ($1, $2, 'Foreign Secret Issue', 'todo', 'medium', 'member', $3, 1)`, foreignIssueID, wsB, ownerID); err != nil {
		t.Fatalf("insert foreign issue: %v", err)
	}
	taskID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO agent_task_queue (id, agent_id, runtime_id, status) VALUES ($1, $2, $3, 'completed')`, taskID, agentID, rtID); err != nil {
		t.Fatalf("insert task: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO task_code_review (id, workspace_id, task_id, issue_id, execution_mode, attribution_mode, review_summary, is_final, total_files, unavailable_reason, captured_at) VALUES (gen_random_uuid(), $1, $2, $3, 'worktree', 'isolated_worktree', 'Review summary body with enough length', true, 1, '', now())`, wsA, taskID, foreignIssueID); err != nil {
		t.Fatalf("insert code review: %v", err)
	}

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM task_code_review WHERE task_id = $1`, taskID)
		_, _ = pool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, taskID)
		_, _ = pool.Exec(ctx, `DELETE FROM issue WHERE id = $1`, foreignIssueID)
		_, _ = pool.Exec(ctx, `DELETE FROM channel_chat_session_binding WHERE chat_session_id = $1`, groupSessID)
		_, _ = pool.Exec(ctx, `DELETE FROM chat_session WHERE id IN ($1, $2)`, groupSessID, introSessID)
		_, _ = pool.Exec(ctx, `DELETE FROM agent WHERE id = $1`, agentID)
		_, _ = pool.Exec(ctx, `DELETE FROM agent_runtime WHERE id = $1`, rtID)
		_, _ = pool.Exec(ctx, `DELETE FROM member WHERE workspace_id IN ($1, $2)`, wsA, wsB)
		_, _ = pool.Exec(ctx, `DELETE FROM workspace WHERE id IN ($1, $2)`, wsA, wsB)
	})

	if _, err := svc.LoadSourceMaterial(ctx, ownerID, KnowledgeSourceChat, wsA, groupSessID); !errors.Is(err, ErrKnowledgeForbidden) {
		t.Fatalf("LoadSourceMaterial(group chat) err = %v, want ErrKnowledgeForbidden", err)
	}
	if _, err := svc.LoadSourceMaterial(ctx, ownerID, KnowledgeSourceChat, wsA, introSessID); !errors.Is(err, ErrKnowledgeForbidden) {
		t.Fatalf("LoadSourceMaterial(intro chat) err = %v, want ErrKnowledgeForbidden", err)
	}
	if _, err := svc.LoadSourceMaterial(ctx, ownerID, KnowledgeSourceCodeReview, wsA, taskID); !errors.Is(err, ErrKnowledgeNotFound) {
		t.Fatalf("LoadSourceMaterial(cross-workspace review) err = %v, want ErrKnowledgeNotFound", err)
	}
}

func TestCollaborationActionableNotifications_CustomTerminalStatusAndExcludePushdown(t *testing.T) {
	pool := openAuditServicePool(t)
	ctx := context.Background()
	queries := db.New(pool)

	userID := seedAuditUser(t, pool)
	wsID := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `INSERT INTO workspace (id, name, slug, issue_prefix) VALUES ($1, 'Collab WS', $2, 'CLB')`, wsID, "collab-ws-"+uuid.NewString()[:8]); err != nil {
		t.Fatalf("insert workspace: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO member (id, workspace_id, user_id, role) VALUES (gen_random_uuid(), $1, $2, 'member')`, wsID, userID); err != nil {
		t.Fatalf("insert member: %v", err)
	}
	// Custom workspace status 'shipped' with category='done'.
	if _, err := pool.Exec(ctx, `INSERT INTO issue_status (id, workspace_id, key, name, category, color, position) VALUES (gen_random_uuid(), $1, 'shipped', 'Shipped', 'done', '#22c55e', 99)`, wsID); err != nil {
		t.Fatalf("insert custom issue_status: %v", err)
	}
	shippedIssue := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	openIssueA := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	openIssueB := pgtype.UUID{Bytes: uuid.New(), Valid: true}
	if _, err := pool.Exec(ctx, `
		INSERT INTO issue (id, workspace_id, title, status, priority, creator_type, creator_id, number)
		VALUES
		  ($1, $4, 'Shipped Issue', 'shipped', 'medium', 'member', $5, 1),
		  ($2, $4, 'Open A', 'in_progress', 'medium', 'member', $5, 2),
		  ($3, $4, 'Open B', 'in_progress', 'medium', 'member', $5, 3)
	`, shippedIssue, openIssueA, openIssueB, wsID, userID); err != nil {
		t.Fatalf("insert issues: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO collaboration_notification (id, recipient_user_id, issue_id, event_seq, kind, source_kind)
		VALUES
		  (gen_random_uuid(), $1, $2, 1, 'ai_failed', 'issue'),
		  (gen_random_uuid(), $1, $3, 1, 'ai_failed', 'issue'),
		  (gen_random_uuid(), $1, $4, 1, 'ai_failed', 'issue')
	`, userID, shippedIssue, openIssueA, openIssueB); err != nil {
		t.Fatalf("insert collaboration_notification: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM collaboration_notification WHERE recipient_user_id = $1`, userID)
		_, _ = pool.Exec(ctx, `DELETE FROM issue WHERE workspace_id = $1`, wsID)
		_, _ = pool.Exec(ctx, `DELETE FROM issue_status WHERE workspace_id = $1`, wsID)
		_, _ = pool.Exec(ctx, `DELETE FROM member WHERE workspace_id = $1`, wsID)
		_, _ = pool.Exec(ctx, `DELETE FROM workspace WHERE id = $1`, wsID)
	})

	counts, err := queries.CountActionRequiredCollaborationNotifications(ctx, db.CountActionRequiredCollaborationNotificationsParams{
		RecipientID:     userID,
		ExcludeIssueIds: []pgtype.UUID{openIssueA},
	})
	if err != nil {
		t.Fatalf("CountActionRequiredCollaborationNotifications: %v", err)
	}
	// Shipped issue (custom category='done') must be excluded -> total=2 (openA + openB), exclusive=1 (openB).
	if counts.TotalCount != 2 || counts.ExclusiveCount != 1 {
		t.Fatalf("counts = %+v, want TotalCount=2 ExclusiveCount=1", counts)
	}

	rows, err := queries.ListAccountActionableCollaborationNotifications(ctx, db.ListAccountActionableCollaborationNotificationsParams{
		RecipientID:     userID,
		ExcludeIssueIds: []pgtype.UUID{openIssueA},
	})
	if err != nil {
		t.Fatalf("ListAccountActionableCollaborationNotifications: %v", err)
	}
	if len(rows) != 1 || rows[0].CollaborationNotification.IssueID != openIssueB {
		t.Fatalf("expected only openIssueB after custom terminal status & SQL exclude pushdown, got %d rows", len(rows))
	}
}
