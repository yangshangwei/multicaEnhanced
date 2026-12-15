package handler

import (
	"context"
	"encoding/base64"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestCollaborationAccountReadIgnoresAmbientWorkspaceAndKeepsPrivateIdentity(t *testing.T) {
	issue := collaborationBoundaryIssue(t, testWorkspaceID)
	suffix := uuid.NewString()
	external := dbfx.User(t, "External collaborator", "private-email-"+suffix+"@example.test")
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{"issue_id": issue, "user_id": external}, "issue_id=$1 AND user_id=$2", issue, external)
	dbfx.Exec(t, `UPDATE issue SET assignee_type='member',assignee_id=$2 WHERE id=$1`, issue, external)
	dbfx.Exec(t, `UPDATE issue_collaboration SET revision=9007199254740993 WHERE issue_id=$1`, issue)
	dbfx.Exec(t, `UPDATE collaboration_session SET control_version=9007199254740995 WHERE issue_id=$1`, issue)
	r := withURLParam(newRequest(http.MethodGet, "/api/collaboration/issues/"+issue, nil), "id", issue)
	r.Header.Set("X-Workspace-ID", "not-the-source-workspace")
	r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{UserID: external, Kind: auth.CredentialJWT}))
	var out CollaborationIssueResponse
	response := testutil.Call(t, testHandler.GetCollaborationIssue, r).Want(http.StatusOK)
	response.JSON(&out)
	if out.ID != issue || out.SourceWorkspace.ID != testWorkspaceID || out.Handler.UserID != external || !out.Handler.External || out.Handler.Name != "External collaborator" {
		t.Fatalf("wrong account/object projection: %+v", out)
	}
	if out.Revision != "9007199254740993" || out.Session.ControlVersion != "9007199254740995" {
		t.Fatalf("lost bigint precision: %+v", out)
	}
	if !out.Capabilities.Edit || out.Capabilities.Complete || out.Capabilities.EditSourceStructure {
		t.Fatalf("wrong external handler rights: %+v", out.Capabilities)
	}
	// Marshal only the explicit DTO: neither user email nor profile/username
	// fields belong to an external collaborator summary.
	if strings.Contains(response.Body.String(), "private-email") || strings.Contains(response.Body.String(), `"email"`) || strings.Contains(response.Body.String(), `"username"`) {
		t.Fatal("private account fields leaked in collaboration response")
	}
	if response.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("private collaboration response can be cached")
	}
	for _, principal := range []auth.AuthenticatedPrincipal{
		{UserID: external, Kind: auth.CredentialTask},
		{UserID: external, Kind: auth.CredentialJWT, Restricted: true},
		{UserID: uuid.NewString(), Kind: auth.CredentialJWT},
	} {
		r := withURLParam(newRequest(http.MethodGet, "/api/collaboration/issues/"+issue, nil), "id", issue)
		r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), principal))
		testutil.Call(t, testHandler.GetCollaborationIssue, r).Want(http.StatusNotFound)
	}
}

func TestCollaborationIssueProjectsCalendarDatesForExternalParticipant(t *testing.T) {
	issue := collaborationBoundaryIssue(t, testWorkspaceID)
	viewer := dbfx.User(t, "Calendar participant", "calendar-"+uuid.NewString()+"@example.invalid")
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{"issue_id": issue, "user_id": viewer}, "issue_id=$1 AND user_id=$2", issue, viewer)
	read := func() map[string]any {
		t.Helper()
		r := withURLParam(newRequest(http.MethodGet, "/api/collaboration/issues/"+issue, nil), "id", issue)
		r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{UserID: viewer, Kind: auth.CredentialJWT}))
		return testutil.Call(t, testHandler.GetCollaborationIssue, r).Want(http.StatusOK).Map()
	}
	for _, key := range []string{"start_date", "due_date"} {
		if value, present := read()[key]; !present || value != nil {
			t.Fatalf("unset %s must be explicit null, got %v (present %v)", key, value, present)
		}
	}
	dbfx.Exec(t, `UPDATE issue SET start_date='2026-10-14',due_date='2026-10-31' WHERE id=$1`, issue)
	populated := read()
	if populated["start_date"] != "2026-10-14" || populated["due_date"] != "2026-10-31" {
		t.Fatalf("dates must use the ordinary calendar-date wire format: %v", populated)
	}
	dbfx.Exec(t, `UPDATE issue SET due_date=NULL WHERE id=$1`, issue)
	cleared := read()
	if cleared["start_date"] != "2026-10-14" || cleared["due_date"] != nil {
		t.Fatalf("clearing due date changed the independent start date: %v", cleared)
	}
}

func TestCollaborationWorkbenchKeepsResponsibilityParticipationAndPaginationSeparate(t *testing.T) {
	current := collaborationBoundaryIssue(t, testWorkspaceID)
	done := collaborationBoundaryIssue(t, testWorkspaceID)
	dbfx.Exec(t, `UPDATE issue SET status='done' WHERE id=$1`, done)
	transferred := collaborationBoundaryIssue(t, testWorkspaceID)
	external := dbfx.User(t, "Workbench handler", "workbench-"+uuid.NewString()+"@example.test")
	dbfx.Exec(t, `UPDATE issue SET assignee_id=$2 WHERE id=$1`, transferred, external)
	dbfx.Exec(t, `UPDATE issue SET updated_at='2026-10-13T01:00:00Z' WHERE id=ANY($1::uuid[])`, []string{current, done, transferred})
	memberOnly := collaborationBoundaryIssue(t, testWorkspaceID)
	dbfx.Exec(t, `DELETE FROM issue_participant WHERE issue_id=$1 AND user_id=$2`, memberOnly, testUserID)
	dbfx.Issue(t, "Ordinary issue is not a collaboration workbench item")
	call := func(query string) CollaborationWorkbenchResponse {
		t.Helper()
		r := newRequest(http.MethodGet, "/api/me/workbench?"+query, nil)
		r.Header.Set("X-Workspace-ID", "invalid-ambient-workspace")
		r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{UserID: testUserID, Kind: auth.CredentialJWT}))
		var result CollaborationWorkbenchResponse
		testutil.Call(t, testHandler.GetCollaborationWorkbench, r).Want(http.StatusOK).JSON(&result)
		return result
	}
	active := call("view=current")
	if active.Total != 1 || len(active.Items) != 1 || active.Items[0].ID != current {
		t.Fatalf("current responsibility list: %+v", active)
	}
	page := call("view=participating&limit=1")
	if page.Total != 3 || len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("participation first page: %+v", page)
	}
	seen := map[string]bool{page.Items[0].ID: true}
	for page.NextCursor != nil {
		page = call("view=participating&limit=1&cursor=" + *page.NextCursor)
		if page.Total != 3 {
			t.Fatalf("cursor changed total from visible predicate: %+v", page)
		}
		for _, item := range page.Items {
			if seen[item.ID] {
				t.Fatal("pagination repeated identity")
			}
			seen[item.ID] = true
		}
	}
	if len(seen) != 3 || !seen[current] || !seen[done] || !seen[transferred] {
		t.Fatalf("lost participating history: %+v", seen)
	}
	oldCursor := base64.RawURLEncoding.EncodeToString([]byte(`{"updated_at":"1970-01-01T00:00:00Z","id":"00000000-0000-4000-8000-000000000001"}`))
	empty := call("view=participating&limit=1&cursor=" + oldCursor)
	if len(empty.Items) != 0 || empty.Total != 3 || empty.NextCursor != nil {
		t.Fatalf("empty page lost total or array shape: %+v", empty)
	}
	for _, query := range []string{"view=unknown", "limit=0", "cursor=not-a-cursor"} {
		r := newRequest(http.MethodGet, "/api/me/workbench?"+query, nil)
		r = r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{UserID: testUserID, Kind: auth.CredentialJWT}))
		testutil.Call(t, testHandler.GetCollaborationWorkbench, r).Want(http.StatusBadRequest)
	}
}

func TestCollaborationWorkbenchWorksWithoutAnyWorkspaceMembership(t *testing.T) {
	issue := collaborationBoundaryIssue(t, testWorkspaceID)
	viewer := dbfx.User(t, "No-workspace participant", "no-space-"+uuid.NewString()+"@example.test")
	dbfx.InsertNoID(t, "issue_participant", testutil.Cols{"issue_id": issue, "user_id": viewer}, "issue_id=$1 AND user_id=$2", issue, viewer)
	dbfx.Exec(t, `UPDATE issue SET assignee_id=$2 WHERE id=$1`, issue, viewer)
	request := func() *http.Request {
		r := newRequest(http.MethodGet, "/api/me/workbench", nil)
		return r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{UserID: viewer, Kind: auth.CredentialJWT}))
	}
	var page CollaborationWorkbenchResponse
	testutil.Call(t, testHandler.GetCollaborationWorkbench, request()).Want(http.StatusOK).JSON(&page)
	if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != issue {
		t.Fatalf("zero-space account cannot see assigned collaboration: %+v", page)
	}
	dbfx.Exec(t, `UPDATE issue_participant SET revoked_at=now(),epoch=epoch+1 WHERE issue_id=$1 AND user_id=$2`, issue, viewer)
	testutil.Call(t, testHandler.GetCollaborationWorkbench, request()).Want(http.StatusOK).JSON(&page)
	if page.Total != 0 || len(page.Items) != 0 {
		t.Fatalf("revoked participant retained workbench data: %+v", page)
	}
	dbfx.Exec(t, `UPDATE "user" SET disabled_at=now() WHERE id=$1`, viewer)
	testutil.Call(t, testHandler.GetCollaborationWorkbench, request()).Want(http.StatusForbidden)
}

func TestCollaborationWorkbenchTriagePinSnoozeArchiveAndSweep(t *testing.T) {
	issueA := collaborationBoundaryIssue(t, testWorkspaceID)
	issueB := collaborationBoundaryIssue(t, testWorkspaceID)
	issueC := collaborationBoundaryIssue(t, testWorkspaceID)
	dbfx.Exec(t, `UPDATE issue SET updated_at='2026-10-13T01:00:00Z' WHERE id=$1`, issueA)
	dbfx.Exec(t, `UPDATE issue SET updated_at='2026-10-13T02:00:00Z' WHERE id=$1`, issueB)
	dbfx.Exec(t, `UPDATE issue SET updated_at='2026-10-13T03:00:00Z' WHERE id=$1`, issueC)

	asUser := func(r *http.Request, userID string) *http.Request {
		r.Header.Set("X-Workspace-ID", "invalid-ambient-workspace")
		return r.WithContext(auth.WithAuthenticatedPrincipal(r.Context(), auth.AuthenticatedPrincipal{
			UserID: userID,
			Kind:   auth.CredentialJWT,
		}))
	}
	listWorkbench := func(query string) CollaborationWorkbenchResponse {
		t.Helper()
		r := asUser(newRequest(http.MethodGet, "/api/me/workbench?"+query, nil), testUserID)
		var out CollaborationWorkbenchResponse
		testutil.Call(t, testHandler.GetCollaborationWorkbench, r).Want(http.StatusOK).JSON(&out)
		return out
	}
	setPin := func(issueID string, pinned bool) *testutil.Response {
		t.Helper()
		r := asUser(withURLParam(newRequest(http.MethodPut, "/api/me/workbench/issues/"+issueID+"/pin", map[string]any{"pinned": pinned}), "issueId", issueID), testUserID)
		return testutil.Call(t, testHandler.SetCollaborationWorkbenchPin, r)
	}
	snoozeIssue := func(issueID, until, note string) *testutil.Response {
		t.Helper()
		r := asUser(withURLParam(newRequest(http.MethodPost, "/api/me/workbench/issues/"+issueID+"/snooze", map[string]any{"snoozed_until": until, "note": note}), "issueId", issueID), testUserID)
		return testutil.Call(t, testHandler.SnoozeCollaborationWorkbenchIssue, r)
	}
	unsnoozeIssue := func(issueID string) *testutil.Response {
		t.Helper()
		r := asUser(withURLParam(newRequest(http.MethodPost, "/api/me/workbench/issues/"+issueID+"/unsnooze", nil), "issueId", issueID), testUserID)
		return testutil.Call(t, testHandler.UnsnoozeCollaborationWorkbenchIssue, r)
	}
	setArchive := func(issueID string, archived bool) *testutil.Response {
		t.Helper()
		r := asUser(withURLParam(newRequest(http.MethodPut, "/api/me/workbench/issues/"+issueID+"/archive", map[string]any{"archived": archived}), "issueId", issueID), testUserID)
		return testutil.Call(t, testHandler.SetCollaborationWorkbenchArchive, r)
	}

	initial := listWorkbench("view=current")
	if initial.Total != 3 || initial.SnoozedCount != 0 || initial.ArchivedCount != 0 {
		t.Fatalf("unexpected initial workbench counts: %+v", initial)
	}
	if len(initial.Items) != 3 || initial.Items[0].ID != issueC || initial.Items[1].ID != issueB || initial.Items[2].ID != issueA {
		t.Fatalf("unexpected initial ordering: %+v", initial.Items)
	}

	// Pinning puts pinned items first sorted by pinned_at DESC, and cursor pagination preserves order.
	var pinResp CollaborationWorkbenchTriageResponse
	setPin(issueA, true).Want(http.StatusOK).JSON(&pinResp)
	if pinResp.PinnedAt == nil {
		t.Fatal("expected pinned_at to be populated")
	}
	setPin(issueB, true).Want(http.StatusOK)

	var pagedIDs []string
	page := listWorkbench("view=current&filter=active&limit=1")
	if page.Total != 3 || len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("unexpected first active page: %+v", page)
	}
	pagedIDs = append(pagedIDs, page.Items[0].ID)
	for page.NextCursor != nil {
		page = listWorkbench("view=current&filter=active&limit=1&cursor=" + *page.NextCursor)
		for _, item := range page.Items {
			pagedIDs = append(pagedIDs, item.ID)
		}
	}
	if strings.Join(pagedIDs, ",") != strings.Join([]string{issueB, issueA, issueC}, ",") {
		t.Fatalf("expected pinned-first paginated order [%s %s %s], got %v", issueB, issueA, issueC, pagedIDs)
	}

	// Snooze validation & sub-view pagination (sorted by snoozed_until ASC).
	snoozeIssue(issueB, time.Now().Add(-time.Minute).UTC().Format(time.RFC3339), "").Want(http.StatusBadRequest)
	snoozeIssue(issueB, time.Now().Add(time.Hour).UTC().Format(time.RFC3339), strings.Repeat("字", 201)).Want(http.StatusBadRequest)

	untilB := time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339)
	untilC := time.Now().Add(4 * time.Hour).UTC().Format(time.RFC3339)
	snoozeIssue(issueB, untilB, "  Wait for client reply  ").Want(http.StatusOK)
	snoozeIssue(issueC, untilC, "Next sprint").Want(http.StatusOK)

	activeAfterSnooze := listWorkbench("view=current")
	if activeAfterSnooze.Total != 1 || activeAfterSnooze.SnoozedCount != 2 || len(activeAfterSnooze.Items) != 1 || activeAfterSnooze.Items[0].ID != issueA {
		t.Fatalf("unexpected active list after snooze: %+v", activeAfterSnooze)
	}

	snoozedPage1 := listWorkbench("view=current&filter=snoozed&limit=1")
	if snoozedPage1.Total != 2 || snoozedPage1.SnoozedCount != 2 || len(snoozedPage1.Items) != 1 || snoozedPage1.Items[0].ID != issueB || snoozedPage1.Items[0].SnoozeNote != "Wait for client reply" || snoozedPage1.NextCursor == nil {
		t.Fatalf("unexpected snoozed page 1: %+v", snoozedPage1)
	}
	snoozedPage2 := listWorkbench("view=current&filter=snoozed&limit=1&cursor=" + *snoozedPage1.NextCursor)
	if len(snoozedPage2.Items) != 1 || snoozedPage2.Items[0].ID != issueC || snoozedPage2.NextCursor != nil {
		t.Fatalf("unexpected snoozed page 2: %+v", snoozedPage2)
	}

	// Unsnooze (remind now) restores item to active with reminded_at populated and pin preserved.
	var unsnoozeResp CollaborationWorkbenchTriageResponse
	unsnoozeIssue(issueB).Want(http.StatusOK).JSON(&unsnoozeResp)
	if unsnoozeResp.SnoozedUntil != nil || unsnoozeResp.RemindedAt == nil || unsnoozeResp.PinnedAt == nil {
		t.Fatalf("unexpected unsnooze receipt: %+v", unsnoozeResp)
	}

	// Due snooze auto-wakes in ListWorkbench and is swept by expireCollaborationWorkbenchSnoozesOnce.
	dbfx.Exec(t, `UPDATE issue_participant SET workbench_snoozed_until=now()-interval '1 minute' WHERE issue_id=$1 AND user_id=$2`, issueC, testUserID)
	wokenList := listWorkbench("view=current")
	if wokenList.Total != 3 || wokenList.SnoozedCount != 0 {
		t.Fatalf("due snooze did not wake in ListWorkbench: %+v", wokenList)
	}
	var wokenC *CollaborationWorkbenchItem
	for i := range wokenList.Items {
		if wokenList.Items[i].ID == issueC {
			wokenC = &wokenList.Items[i]
			break
		}
	}
	if wokenC == nil || wokenC.SnoozedUntil != nil || wokenC.RemindedAt == nil {
		t.Fatalf("expected woken item with reminded_at populated, got %+v", wokenC)
	}
	if err := testHandler.expireCollaborationWorkbenchSnoozesOnce(context.Background()); err != nil {
		t.Fatalf("expireCollaborationWorkbenchSnoozesOnce failed: %v", err)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM issue_participant WHERE issue_id=$1 AND user_id=$2 AND workbench_snoozed_until IS NULL AND workbench_reminded_at IS NOT NULL`, issueC, testUserID); n != 1 {
		t.Fatal("snooze expiry sweep did not clear workbench_snoozed_until and set workbench_reminded_at")
	}

	// Archiving clears pin/snooze metadata and blocks pin/snooze/unsnooze with 409 until unarchived.
	var archiveResp CollaborationWorkbenchTriageResponse
	setArchive(issueB, true).Want(http.StatusOK).JSON(&archiveResp)
	if archiveResp.ArchivedAt == nil || archiveResp.PinnedAt != nil || archiveResp.SnoozedUntil != nil || archiveResp.SnoozeNote != "" || archiveResp.RemindedAt != nil {
		t.Fatalf("archiving did not clear pin/snooze state: %+v", archiveResp)
	}
	setPin(issueB, true).Want(http.StatusConflict)
	snoozeIssue(issueB, time.Now().Add(time.Hour).UTC().Format(time.RFC3339), "").Want(http.StatusConflict)
	unsnoozeIssue(issueB).Want(http.StatusConflict)

	archivedList := listWorkbench("view=current&filter=archived")
	if archivedList.Total != 1 || archivedList.ArchivedCount != 1 || len(archivedList.Items) != 1 || archivedList.Items[0].ID != issueB {
		t.Fatalf("unexpected archived list: %+v", archivedList)
	}

	setArchive(issueB, false).Want(http.StatusOK)
	restoredList := listWorkbench("view=current")
	if restoredList.Total != 3 || restoredList.ArchivedCount != 0 {
		t.Fatalf("unexpected active list after unarchive: %+v", restoredList)
	}

	// Participating view also supports pinning, snoozing, and archiving (including issues handled by someone else).
	otherHandler := dbfx.User(t, "Other workbench handler", "wb-other-"+uuid.NewString()+"@example.test")
	dbfx.Exec(t, `UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1`, issueA, otherHandler)
	setPin(issueA, true).Want(http.StatusOK)
	setPin(issueB, false).Want(http.StatusOK)
	participatingActive := listWorkbench("view=participating")
	if participatingActive.Total != 3 || len(participatingActive.Items) != 3 || participatingActive.Items[0].ID != issueA {
		t.Fatalf("expected pinned participating-only issue first, got %+v", participatingActive)
	}
	snoozeIssue(issueA, time.Now().Add(2*time.Hour).UTC().Format(time.RFC3339), "Follow up later").Want(http.StatusOK)
	participatingSnoozed := listWorkbench("view=participating&filter=snoozed")
	if participatingSnoozed.Total != 1 || participatingSnoozed.SnoozedCount != 1 || len(participatingSnoozed.Items) != 1 || participatingSnoozed.Items[0].ID != issueA || participatingSnoozed.Items[0].SnoozeNote != "Follow up later" {
		t.Fatalf("unexpected participating snoozed list: %+v", participatingSnoozed)
	}
	setArchive(issueA, true).Want(http.StatusOK)
	participatingArchived := listWorkbench("view=participating&filter=archived")
	if participatingArchived.Total != 1 || participatingArchived.ArchivedCount != 1 || participatingArchived.SnoozedCount != 0 || len(participatingArchived.Items) != 1 || participatingArchived.Items[0].ID != issueA {
		t.Fatalf("unexpected participating archived list: %+v", participatingArchived)
	}
	setArchive(issueA, false).Want(http.StatusOK)

	// Invalid filter queries and unauthorized/non-collaboration issues are rejected cleanly.
	for _, query := range []string{"view=current&filter=invalid", "view=participating&filter=invalid"} {
		r := asUser(newRequest(http.MethodGet, "/api/me/workbench?"+query, nil), testUserID)
		testutil.Call(t, testHandler.GetCollaborationWorkbench, r).Want(http.StatusBadRequest)
	}
	ordinaryIssue := dbfx.Issue(t, "Ordinary non-collaboration issue")
	setPin(ordinaryIssue, true).Want(http.StatusNotFound)
	outsider := dbfx.User(t, "Workbench outsider", "wb-outsider-"+uuid.NewString()+"@example.test")
	rOutsider := asUser(withURLParam(newRequest(http.MethodPut, "/api/me/workbench/issues/"+issueA+"/pin", map[string]any{"pinned": true}), "issueId", issueA), outsider)
	testutil.Call(t, testHandler.SetCollaborationWorkbenchPin, rOutsider).Want(http.StatusNotFound)
}
