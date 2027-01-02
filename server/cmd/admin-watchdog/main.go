// Command admin-watchdog observes a password deployment from outside its API,
// detector and notification worker. It only needs access to detector metadata.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

type config struct {
	api, model, primary, escalation string
	db                              *pgx.ConnConfig
}

func settings(getenv func(string) string) (config, bool) {
	c := config{
		api:        strings.TrimRight(getenv("MULTICA_WATCHDOG_API_URL"), "/"),
		model:      getenv("MULTICA_WATCHDOG_MODEL_URL"),
		primary:    getenv("MULTICA_WATCHDOG_WEBHOOK_URL"),
		escalation: getenv("MULTICA_WATCHDOG_ESCALATION_URL"),
	}
	dsn := getenv("MULTICA_WATCHDOG_DATABASE_URL")
	dbURL, err := url.Parse(dsn)
	if err != nil || (dbURL.Scheme != "postgresql" && dbURL.Scheme != "postgres") || dbURL.Hostname() == "" || dbURL.User.Username() == "" || strings.Trim(dbURL.Path, "/") == "" {
		return config{}, false
	}
	if c.api == "" || (c.primary == "" && c.escalation != "") {
		return config{}, false
	}
	for _, endpoint := range []string{c.api, c.model, c.primary, c.escalation} {
		if endpoint == "" {
			continue
		}
		u, err := url.Parse(endpoint)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Fragment != "" || (endpoint == c.api && (u.RawQuery != "" || u.ForceQuery)) {
			return config{}, false
		}
	}
	db, err := pgx.ParseConfig(dsn)
	if err != nil {
		return config{}, false
	}
	db.RuntimeParams["default_transaction_read_only"] = "on"
	db.RuntimeParams["statement_timeout"] = "2500"
	c.db = db
	return c, true
}

var client = &http.Client{
	Timeout:       3 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func run(ctx context.Context, c config, once bool) int {
	encoder := json.NewEncoder(os.Stdout)
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	var incident monitor
	for {
		status := probe(ctx, c)
		if ctx.Err() != nil {
			return 0
		}
		now := time.Now().UTC()
		_ = encoder.Encode(struct {
			Time   time.Time `json:"time"`
			Checks checks    `json:"checks"`
		}{now, status})
		if once {
			if status.ok() {
				return 0
			}
			return 1
		}
		if event := incident.observe(now, status); event != nil {
			fmt.Fprintf(os.Stderr, "watchdog event=%s incident=%s\n", event.Event, event.IncidentID)
			targets := []string{c.primary}
			if event.Event == "escalated" && c.escalation != "" {
				targets = []string{c.escalation}
			}
			if event.Event == "recovered" && event.Escalated && c.escalation != c.primary {
				targets = append(targets, c.escalation)
			}
			for _, target := range targets {
				if target != "" && !deliver(ctx, target, *event) {
					fmt.Fprintf(os.Stderr, "watchdog delivery failed event_id=%s\n", event.ID)
				}
			}
		}
		select {
		case <-ctx.Done():
			return 0
		case <-ticker.C:
		}
	}
}

func main() {
	once := flag.Bool("once", false, "Print a single snapshot and exit without sending notifications")
	flag.Parse()
	c, ok := settings(os.Getenv)
	if !ok || flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "Invalid watchdog configuration. Check MULTICA_WATCHDOG_* settings.")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, c, *once)
	stop()
	os.Exit(code)
}
