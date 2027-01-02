package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestConfiguration(t *testing.T) {
	env := map[string]string{"MULTICA_WATCHDOG_API_URL": "http://localhost:8080/", "MULTICA_WATCHDOG_DATABASE_URL": "postgresql://observer@localhost/test"}
	read := func(k string) string { return env[k] }
	c, ok := settings(read)
	if !ok || c.api != "http://localhost:8080" || c.db.RuntimeParams["default_transaction_read_only"] != "on" || c.db.RuntimeParams["statement_timeout"] != "2500" {
		t.Fatal("invalid read-only configuration")
	}
	for _, tc := range []struct{ k, v string }{
		{"DATABASE_URL", ""}, {"DATABASE_URL", "  "}, {"DATABASE_URL", "postgresql://localhost/test"}, {"DATABASE_URL", "postgres://observer@localhost"},
		{"API_URL", "https://localhost:8080/?x=1"}, {"API_URL", ""}, {"MODEL_URL", "file:///dev/null"},
		{"WEBHOOK_URL", "http://user@localhost/hook"}, {"ESCALATION_URL", "https://localhost/hook"},
	} {
		k := "MULTICA_WATCHDOG_" + tc.k
		old := env[k]
		env[k] = tc.v
		if _, ok = settings(read); ok {
			t.Errorf("accepted invalid %s configuration", tc.k)
		}
		env[k] = old
	}
}

func TestDetectorEvidence(t *testing.T) {
	now := time.Now().UTC()
	old := now.Add(-61 * time.Second)
	future := now.Add(61 * time.Second)
	data := map[string]observation{}
	if state, _ := detectorState(now, data); state != unknown {
		t.Fatal("no detector observations")
	}
	data["execution_failed"] = observation{source: "unavailable"}
	if state, rule := detectorState(now, data); state != unavailable || rule != "execution_failed" {
		t.Fatal("first failure hidden by unobserved sources")
	}
	for _, rule := range rules {
		data[rule] = observation{source: "healthy", complete: true, success: &now}
	}
	if state, _ := detectorState(now, data); state != healthy {
		t.Fatal("complete scan not healthy")
	}
	for _, name := range []string{"installation_offline", "capacity_shortage", "failure_rate"} {
		delete(data, name)
		if state, rule := detectorState(now, data); state != unknown || rule != name {
			t.Fatalf("missing detector %s reported as %s %s", name, state, rule)
		}
		data[name] = observation{source: "healthy", complete: true, success: &now}
	}
	delete(data, "consecutive_failures")
	if state, rule := detectorState(now, data); state != unknown || rule != "consecutive_failures" {
		t.Fatal("missing consecutive failure detector hidden by healthy rules")
	}
	data["consecutive_failures"] = observation{source: "healthy", complete: true, success: &now}
	for _, tc := range []struct {
		o    observation
		want string
	}{
		{observation{source: "healthy", success: &old}, overdue},
		{observation{source: "healthy", success: &future, complete: true}, unknown},
		{observation{source: "healthy", success: &now}, incomplete},
		{observation{source: "healthy", success: &now, complete: true, missing: 1}, incomplete},
		{observation{source: "healthy", complete: true}, unknown},
	} {
		data["run_timeout"] = tc.o
		if state, rule := detectorState(now, data); state != tc.want || rule != "run_timeout" {
			t.Errorf("%s %s, wanted %s", rule, state, tc.want)
		}
	}
}

func TestHTTPProbe(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		ready  bool
		want   string
	}{
		{200, `{"status":"ok"}`, false, healthy},
		{200, `{"status":"ok"}`, true, unknown},
		{200, `{"status":"ok","checks":{"db":"ok","migrations":"ok"}}`, true, healthy},
		{503, `{"status":"not_ready","checks":{"db":"error","migrations":"unknown"}}`, true, "database_error"},
		{503, `{"status":"not_ready","checks":{"db":"ok","migrations":"out_of_date"}}`, true, "migration_error"},
		{200, `<html>login</html>`, false, unknown},
		{200, `{"status":"error"}`, false, unavailable},
		{200, `{"status":"ok"}` + strings.Repeat(" ", 4096), false, unknown},
		{500, "", false, unavailable},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		}))
		got := httpCheck(t.Context(), server.URL, tc.ready)
		server.Close()
		if got != tc.want {
			t.Errorf("status %d ready=%v returned %s, wanted %s", tc.status, tc.ready, got, tc.want)
		}
	}
}

func TestEscalationAndVerifiedRecovery(t *testing.T) {
	now := time.Now().UTC()
	ok := checks{API: healthy, Readiness: healthy, Database: healthy, Detector: healthy}
	bad := ok
	bad.API = unavailable
	var m monitor
	for _, sample := range []checks{bad, ok, bad} {
		if m.observe(now, sample) != nil {
			t.Fatal("flapping probe opened incident")
		}
	}
	opened := m.observe(now, bad)
	if opened == nil || opened.Event != "opened" || opened.IncidentID == "" {
		t.Fatal("did not open incident")
	}
	if m.observe(now.Add(time.Minute), bad) != nil {
		t.Fatal("duplicate open")
	}
	pending := ok
	pending.Detector = incomplete
	if m.observe(now.Add(2*time.Minute), pending) != nil {
		t.Fatal("first sample sent update")
	}
	change := m.observe(now.Add(3*time.Minute), pending)
	if change == nil || change.Event != "updated" || change.IncidentID != opened.IncidentID {
		t.Fatal("missing detector update")
	}
	escalated := m.observe(now.Add(5*time.Minute), pending)
	if escalated == nil || escalated.Event != "escalated" || escalated.IncidentID != opened.IncidentID || escalated.ID == opened.ID {
		t.Fatal("missing escalation")
	}
	for _, sample := range []checks{pending, ok, pending, ok} {
		if m.observe(now.Add(6*time.Minute), sample) != nil {
			t.Fatal("premature recovery or duplicate escalation")
		}
	}
	closed := m.observe(now.Add(7*time.Minute), ok)
	if closed == nil || closed.Event != "recovered" || closed.IncidentID != opened.IncidentID || !closed.Escalated || m.id != "" {
		t.Fatal("missing recovery")
	}
}

func TestDeliveryRetryAndRedirect(t *testing.T) {
	var calls atomic.Int32
	msg := notification{ID: "event", IncidentID: "incident", Event: "opened", Checks: checks{Detector: unknown}}
	payload, _ := json.Marshal(msg)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") != msg.ID || !bytes.Equal(body, payload) {
			t.Error("unstable delivery")
		}
		n := calls.Add(1)
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "/capture", 307)
			return
		}
		if n == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	}))
	defer server.Close()
	if !deliver(t.Context(), server.URL, msg) || calls.Load() != 2 {
		t.Error("retry failed")
	}
	if deliver(t.Context(), server.URL+"/redirect", msg) || calls.Load() != 3 {
		t.Error("redirect followed")
	}
}
