package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/google/uuid"
)

type notification struct {
	ID         string    `json:"event_id"`
	IncidentID string    `json:"incident_id"`
	Event      string    `json:"event"`
	Time       time.Time `json:"time"`
	Checks     checks    `json:"checks"`
	Escalated  bool      `json:"escalated"`
}

// Combine correlated failures into one incident. Require two good samples
// before closing it, including when the API recovers before the detector.
type monitor struct {
	id         string
	opened     time.Time
	bad, good  int
	escalated  bool
	last, sent checks
}

func (m *monitor) observe(now time.Time, c checks) *notification {
	event := ""
	if c.ok() {
		m.bad = 0
		if m.id == "" {
			return nil
		}
		m.good++
		if m.good < 2 {
			return nil
		}
		event = "recovered"
	} else {
		m.good = 0
		m.bad++
		stable := m.last == c
		m.last = c
		if m.bad < 2 {
			return nil
		}
		switch {
		case m.id == "":
			m.id = uuid.NewString()
			m.opened = now
			event = "opened"
		case !m.escalated && now.Sub(m.opened) >= 5*time.Minute:
			m.escalated = true
			event = "escalated"
		case stable && c != m.sent:
			event = "updated"
		default:
			return nil
		}
	}
	m.sent = c
	n := &notification{uuid.NewString(), m.id, event, now, c, m.escalated}
	if event == "recovered" {
		*m = monitor{}
	}
	return n
}

func deliver(ctx context.Context, target string, n notification) bool {
	payload, err := json.Marshal(n)
	if err != nil {
		return false
	}
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return false
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(payload))
		if err != nil {
			return false
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", n.ID)
		res, err := client.Do(req)
		if err != nil {
			continue
		}
		res.Body.Close()
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			return true
		}
		if res.StatusCode < 500 && res.StatusCode != 429 && res.StatusCode != 408 {
			return false
		}
	}
	return false
}
