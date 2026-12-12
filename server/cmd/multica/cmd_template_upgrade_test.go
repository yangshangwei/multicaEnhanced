package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func runTemplateCLI(args ...string) (string, error) {
	cmd := newTemplateUpgradeCommand()
	cmd.SilenceUsage, cmd.SilenceErrors = true, true
	for _, flag := range []string{"profile", "server-url", "workspace-id"} {
		cmd.PersistentFlags().String(flag, "", "")
	}
	var out bytes.Buffer
	cmd.SetOut(&out)
	cmd.SetErr(io.Discard)
	cmd.SetArgs(args)
	err := cmd.Execute()
	return out.String(), err
}

const templateTestID = "41896348-0940-4014-8169-8a049c85ac40"
const templateTestHistoryID = "bbdae762-908f-4492-b7e7-5c35a8c1a0ec"
const templateTestReceipt = `{"history":[{"id":"` + templateTestHistoryID + `","kind":"skill","target_id":"` + templateTestID + `","action":"merge","created_at":"2026-12-12T12:00:00Z","revision":"previous"}]}`

func TestTemplateUpgradeCheck(t *testing.T) {
	for _, name := range []string{"check", "history", "apply", "rollback"} {
		sub, _, err := rootCmd.Find([]string{"template", name})
		if err != nil || sub.Name() != name {
			t.Fatalf("missing template %s", name)
		}
	}
	reportSnapshotFake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/template-upgrades" || r.Header.Get("X-Workspace-ID") != reportSnapshotTestWorkspace {
			t.Errorf("wrong request %s %s", r.Method, r.URL)
			return
		}
		fmt.Fprint(w, `{"items":[{"kind":"skill","id":"`+templateTestID+`","name":"QA","key":"multica-test-report","origin_version":2,"content_version":0,"latest_version":3,"state":"customized","revision":"reviewed","current":{"content":"same\nold","description":"custom","files":[{"path":"guide.md","content":"old file"}]},"latest":{"content":"same\nnew","description":"official","files":[{"path":"intro.md","content":"new file"}]},"warnings":["shared_skill"],"bindings":[{"id":"agent-id","key":"qa-engineer","enabled":false}],"capability":"limited","future":"kept"}]}`)
	})
	out, err := runTemplateCLI("check")
	if err != nil || strings.Contains(out, "old file") {
		t.Fatalf("check %q %v", out, err)
	}
	for _, s := range []string{"customized", "v2", "unknown", "v3", "reviewed", "shared_skill", "agent-id", "qa-engineer", "false", "limited", templateTestID} {
		if !strings.Contains(out, s) {
			t.Errorf("missing %q in %q", s, out)
		}
	}
	out, err = runTemplateCLI("check", "--diff")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"-old", "+new", "-custom", "+official", "guide.md", "-old file", "intro.md", "+new file"} {
		if !strings.Contains(out, s) {
			t.Errorf("diff missing %q in %q", s, out)
		}
	}
	out, err = runTemplateCLI("check", "--output", "json")
	if err != nil || !json.Valid([]byte(out)) || !strings.Contains(out, "kept") || !strings.Contains(out, "same\\nold") {
		t.Fatalf("JSON %s %v", out, err)
	}
}

func TestTemplateUpgradeRefusesUnconfirmedOrInvalidPlans(t *testing.T) {
	reportSnapshotFake(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected request %s", r.URL) })
	path := filepath.Join(t.TempDir(), "plan.json")
	for _, args := range [][]string{{"apply", path}, {"rollback", templateTestHistoryID, "--revision", "now"}, {"rollback", templateTestHistoryID, "--confirm"}} {
		if _, err := runTemplateCLI(args...); err == nil || !strings.Contains(err.Error(), "--") {
			t.Errorf("missing flag allowed %q: %v", args, err)
		}
	}
	for _, plan := range []string{
		`{"changes":[],"Changes":[{"kind":"agent","id":"` + templateTestID + `","revision":"r","action":"upgrade"}]}`,
		`{"changes":[]}`, `{"confirmed":true,"changes":[]}`, `{"changes":[{}]}`, `{"changes":[{"kind":"agent","id":"` + templateTestID + `","revision":"r","action":"merge","merged":{"content":""}}]}`, `{"changes":[{"kind":"squad","id":"` + templateTestID + `","revision":"r","action":"upgrade"}]}{}`} {
		if err := os.WriteFile(path, []byte(plan), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := runTemplateCLI("apply", path, "--confirm"); err == nil {
			t.Errorf("accepted %s", plan)
		}
	}
	t.Setenv("MULTICA_TOKEN", "mat_fake")
	if _, err := runTemplateCLI("check"); err == nil {
		t.Error("task token accepted")
	}
}

func TestTemplateUpgradeApplyHistoryAndRollback(t *testing.T) {
	const changes = `[{"kind":"skill","id":"` + templateTestID + `","revision":"reviewed","action":"merge","merged":{"content":"combined"}},{"kind":"agent","id":"036c945d-8513-40ce-ad92-87c98f811a0a","revision":"preview","action":"upgrade"}]`
	path := filepath.Join(t.TempDir(), "plan.json")
	if err := os.WriteFile(path, []byte(`{"changes":`+changes+`}`), 0600); err != nil {
		t.Fatal(err)
	}
	var requests []string
	reportSnapshotFake(t, func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path)
		if r.Method == "POST" {
			var body struct {
				Confirmed bool
				Changes   []map[string]any
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !body.Confirmed {
				t.Errorf("request %v %v", body, err)
				return
			}
			if len(requests) == 1 {
				if len(body.Changes) != 2 || body.Changes[0]["revision"] != "reviewed" || body.Changes[1]["action"] != "upgrade" {
					t.Errorf("batch %v", body)
					return
				}
				merged, ok := body.Changes[0]["merged"].(map[string]any)
				if !ok || len(merged) != 1 || merged["content"] != "combined" {
					t.Errorf("lost omitted fields %v", body)
				}
				fmt.Fprint(w, `{"history":[{"id":"`+templateTestHistoryID+`","kind":"skill","target_id":"`+templateTestID+`","action":"merge","created_at":"2026-12-12T12:00:00Z","revision":"next"},{"id":"a542a02b-2016-4e6b-94be-38dd33ca3eca","kind":"agent","target_id":"036c945d-8513-40ce-ad92-87c98f811a0a","action":"upgrade","created_at":"2026-12-12T12:00:00Z","revision":"after"}]}`)
				return
			}
			if len(body.Changes) != 1 || body.Changes[0]["id"] != templateTestID || body.Changes[0]["kind"] != "skill" || body.Changes[0]["history_id"] != templateTestHistoryID || body.Changes[0]["revision"] != "now" || body.Changes[0]["action"] != "rollback" {
				t.Errorf("rollback %v", body)
			}
			http.Error(w, "stale", 409)
			return
		}
		fmt.Fprint(w, templateTestReceipt)
	})
	if out, err := runTemplateCLI("apply", path, "--confirm", "--output", "json"); err != nil || !json.Valid([]byte(out)) || !strings.Contains(out, templateTestHistoryID) {
		t.Fatalf("apply %q %v", out, err)
	}
	if out, err := runTemplateCLI("history"); err != nil || !strings.Contains(out, templateTestID) || !strings.Contains(out, "previous") {
		t.Fatalf("history %q %v", out, err)
	}
	if _, err := runTemplateCLI("rollback", templateTestHistoryID, "--revision", "now", "--confirm"); err == nil || !strings.Contains(err.Error(), "409") {
		t.Errorf("lost conflict %v", err)
	}
	if got := strings.Join(requests, ","); got != "POST /api/template-upgrades,GET /api/template-upgrades/history,GET /api/template-upgrades/history,POST /api/template-upgrades" {
		t.Fatal(got)
	}
}

func TestTemplateUpgradeRejectsMalformedResults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plan.json")
	if err := os.WriteFile(path, []byte(`{"changes":[{"kind":"agent","id":"`+templateTestID+`","revision":"reviewed","action":"upgrade"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	reportSnapshotFake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			fmt.Fprint(w, templateTestReceipt)
			return
		}
		fmt.Fprint(w, `{"items":[{}],"history":[{}]}`)
	})
	for _, args := range [][]string{{"check"}, {"history"}, {"apply", path, "--confirm"}} {
		if out, err := runTemplateCLI(args...); err == nil || out != "" {
			t.Errorf("%q trusted an incomplete or unrelated receipt %q err=%v", args, out, err)
		}
	}
}

// Lock contention (409) and an unavailable database (503) are retryable. The
// CLI must not present them as a permission problem the administrator would
// go and fix.
func TestTemplateUpgradeRetryableFailuresAreNotPermissionErrors(t *testing.T) {
	t.Setenv("LC_ALL", "")
	t.Setenv("LC_MESSAGES", "")
	t.Setenv("LANG", "en_US.UTF-8")
	for _, tc := range []struct {
		status int
		body   string
		want   string
	}{
		{http.StatusConflict, `{"error":"artifact_authority_busy"}`, "artifact_authority_busy"},
		{http.StatusServiceUnavailable, `{"error":"artifact_execution_unavailable"}`, "try again"},
	} {
		reportSnapshotFake(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(tc.status)
			fmt.Fprint(w, tc.body)
		})
		_, err := runTemplateCLI("check")
		if err == nil {
			t.Fatalf("%d: check succeeded", tc.status)
		}
		msg := cli.FormatError(err, false)
		if strings.Contains(strings.ToLower(msg), "permission") || !strings.Contains(msg, tc.want) {
			t.Errorf("%d rendered as %q, want a retryable message containing %q", tc.status, msg, tc.want)
		}
	}
}
