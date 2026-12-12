package service

import (
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestFeatureDeliveryGatedRequiresExactProject(t *testing.T) {
	const project = "dec0de00-aaaa-4000-8000-000000000001"
	target := util.MustParseUUID(project)
	t.Setenv("FF_FEATURE_DELIVERY_REVIEW_PROJECT", project)
	for _, value := range []string{"", "true", "*", "100%", project + " ", strings.ToUpper(project), project + "0", "00000000-0000-0000-0000-000000000000", project} {
		t.Setenv("MULTICA_FEATURE_DELIVERY_GATE_PROJECT", value)
		if FeatureDeliveryGated(target) != (value == project) || FeatureDeliveryGated(pgtype.UUID{}) || FeatureDeliveryGated(pgtype.UUID{Valid: true}) || FeatureDeliveryGated(util.MustParseUUID("dec0de00-aaaa-4000-8000-000000000002")) {
			t.Fatalf("unexpected project selection for %q", value)
		}
	}
}

// Startup logging reports what the exact-match gate will do; it never widens it.
func TestFeatureDeliveryGateConfig(t *testing.T) {
	const project = "dec0de00-aaaa-4000-8000-000000000001"
	for _, tc := range []struct {
		name, value, repo, checks string
		enabled                   bool
		problems                  []string
	}{
		{"unset", "", "", "", false, nil},
		{"unset with checks", "", "acme/retry", "unit", false, nil},
		{"canonical", project, "acme/retry", "unit,compat", true, nil},
		{"uppercase", strings.ToUpper(project), "acme/retry", "unit", false, []string{"gate_project_noncanonical"}},
		{"surrounding space", " " + project + " ", "acme/retry", "unit", false, []string{"gate_project_noncanonical"}},
		{"not a UUID", "true", "acme/retry", "unit", false, []string{"gate_project_noncanonical"}},
		{"nil UUID", "00000000-0000-0000-0000-000000000000", "acme/retry", "unit", false, []string{"gate_project_noncanonical"}},
		{"no repository", project, " ", "unit", true, []string{"github_repository_missing"}},
		{"no checks", project, "acme/retry", "", true, []string{"required_checks_missing"}},
		{"blank check", project, "acme/retry", "unit,,compat", true, []string{"required_checks_missing"}},
		{"neither", project, "", "", true, []string{"github_repository_missing", "required_checks_missing"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MULTICA_FEATURE_DELIVERY_GATE_PROJECT", tc.value)
			t.Setenv("MULTICA_FEATURE_DELIVERY_GITHUB_REPOSITORY", tc.repo)
			t.Setenv("MULTICA_FEATURE_DELIVERY_REQUIRED_CHECKS", tc.checks)
			got := FeatureDeliveryGateConfig()
			if got.Project != tc.value || got.Enabled != tc.enabled || strings.Join(got.Problems, ",") != strings.Join(tc.problems, ",") {
				t.Fatalf("config = %+v, want enabled=%v problems=%v", got, tc.enabled, tc.problems)
			}
			if parsed, err := util.ParseUUID(tc.value); err == nil && FeatureDeliveryGated(parsed) != got.Enabled {
				t.Fatalf("reported enabled=%v but the gate disagrees", got.Enabled)
			}
		})
	}
}

func TestFeatureDeliveryRefreshIssuePinned(t *testing.T) {
	issue := db.Issue{ID: testUUID(1), ProjectID: testUUID(2), Revision: 3}
	ctx := WithFeatureDeliveryRefresh(t.Context(), &FeatureDeliveryRefreshRequired{IssueID: issue.ID, ProjectID: issue.ProjectID, Revision: issue.Revision})
	if err := CheckFeatureDeliveryRefreshIssue(ctx, issue); err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{"issue", "project", "revision"} {
		next := issue
		switch change {
		case "issue":
			next.ID = testUUID(4)
		case "project":
			next.ProjectID = testUUID(5)
		case "revision":
			next.Revision++
		}
		var hold DeliveryCompletionError
		if err := CheckFeatureDeliveryRefreshIssue(ctx, next); !errors.As(err, &hold) || hold.Code != "feature_delivery_issue_changed" {
			t.Errorf("%s: %v", change, err)
		}
		if err := CheckFeatureDeliveryRefreshIssue(t.Context(), next); err != nil {
			t.Errorf("unrelated write: %v", err)
		}
	}
}
