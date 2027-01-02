package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	healthy     = "healthy"
	unknown     = "unknown"
	incomplete  = "incomplete"
	overdue     = "overdue"
	unavailable = "unavailable"
)

type checks struct {
	API       string `json:"api"`
	Readiness string `json:"readiness"`
	Database  string `json:"database"`
	Detector  string `json:"detector"`
	Rule      string `json:"rule,omitempty"`
	Model     string `json:"model,omitempty"`
}

func (c checks) ok() bool {
	return c.API == healthy && c.Readiness == healthy && c.Database == healthy && c.Detector == healthy && (c.Model == "" || c.Model == healthy)
}

func probe(ctx context.Context, c config) checks {
	var status checks
	status.API = httpCheck(ctx, c.api+"/health", false)
	status.Readiness = httpCheck(ctx, c.api+"/readyz", true)
	status.Database, status.Detector, status.Rule = detectorCheck(ctx, c.db)
	if c.model != "" {
		status.Model = httpCheck(ctx, c.model, false)
	}
	return status
}

// Treat a proxy login page or partial JSON as unknown, never as a pass.
func httpCheck(ctx context.Context, endpoint string, ready bool) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return unknown
	}
	res, err := client.Do(req)
	if err != nil {
		return unavailable
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK && !(ready && res.StatusCode == http.StatusServiceUnavailable) {
		return unavailable
	}
	var result struct {
		Status string `json:"status"`
		Checks struct {
			DB         string `json:"db"`
			Migrations string `json:"migrations"`
		} `json:"checks"`
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 4097))
	if err != nil || len(b) > 4096 || json.Unmarshal(b, &result) != nil {
		return unknown
	}
	if ready {
		if result.Checks.DB == "error" {
			return "database_error"
		}
		if result.Checks.Migrations == "out_of_date" || result.Checks.Migrations == "error" {
			return "migration_error"
		}
		if result.Checks.DB != "ok" || result.Checks.Migrations != "ok" {
			return unknown
		}
	}
	if res.StatusCode != http.StatusOK || result.Status != "" && result.Status != "ok" {
		return unavailable
	}
	if result.Status == "" {
		return unknown
	}
	return healthy
}

// Only column-level SELECT grants on these two relations are needed.
// Use the database clock to avoid misclassifying lag across hosts.
const detectorSQL = `
 SELECT d.rule, d.source_state, d.scan_complete, d.cycle_unknown_count,
        d.last_successful_at, now()
 FROM public.admin_alert_detector_state d
 JOIN public.organization o ON o.id=d.organization_id
 WHERE o.internal AND o.state='active'
 LIMIT $1`

type observation struct {
	source   string
	complete bool
	missing  int64
	success  *time.Time
}

func detectorCheck(ctx context.Context, db *pgx.ConnConfig) (string, string, string) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, db)
	if err != nil {
		return unavailable, unknown, ""
	}
	defer conn.Close(ctx)
	rows, err := conn.Query(ctx, detectorSQL, len(rules)+1)
	if err != nil {
		return unknown, "query_error", ""
	}
	defer rows.Close()
	evidence := map[string]observation{}
	var now time.Time
	for rows.Next() {
		var rule string
		var o observation
		if rows.Scan(&rule, &o.source, &o.complete, &o.missing, &o.success, &now) != nil {
			return unknown, "query_error", ""
		}
		if _, exists := evidence[rule]; exists {
			return healthy, unknown, ""
		}
		evidence[rule] = o
	}
	if rows.Err() != nil {
		return unknown, "query_error", ""
	}
	state, rule := detectorState(now, evidence)
	return healthy, state, rule
}

var rules = []string{"installation_unreachable", "queue_timeout", "execution_failed", "run_timeout", "consecutive_failures", "installation_offline", "failure_rate", "capacity_shortage"}

func detectorState(now time.Time, all map[string]observation) (string, string) {
	worst, rule := healthy, ""
	priority := map[string]int{healthy: 0, incomplete: 1, unknown: 2, overdue: 3, unavailable: 4}
	for _, name := range rules {
		o := all[name]
		state := healthy
		switch {
		case o.source == "unavailable":
			state = unavailable
		case o.success == nil || o.success.After(now.Add(time.Minute)):
			state = unknown
		case now.Sub(*o.success) > time.Minute:
			state = overdue
		case o.source != "healthy" || !o.complete || o.missing > 0:
			state = incomplete
		}
		if priority[state] > priority[worst] {
			worst, rule = state, name
		}
	}
	if worst == healthy && len(all) != len(rules) {
		return unknown, ""
	}
	return worst, rule
}
