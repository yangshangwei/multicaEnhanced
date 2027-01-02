package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Channels are fixed by the deployment, never by API input. Persist only the
// channel code. The address may include a robot credential, so transport errors
// and response bodies must never reach logs, the database or the UI.
type adminAlertDestination struct {
	channel string
	address string
	smtp    *EmailService
}

var adminAlertChannels = []string{"webhook", "wecom", "dingtalk", "feishu", "email", "escalation"}

func adminAlertDestinations(getenv func(string) string, smtp *EmailService) ([]adminAlertDestination, []string, int32) {
	var escalationMinutes int32
	var destinations []adminAlertDestination
	invalid := []string{}
	for _, channel := range adminAlertChannels {
		key := "MULTICA_ADMIN_ALERT_" + strings.ToUpper(channel) + "_URL"
		if channel == "email" {
			key = "MULTICA_ADMIN_ALERT_EMAIL_TO"
		}
		address := strings.TrimSpace(getenv(key))
		if address == "" {
			continue
		}
		if channel == "email" {
			recipient, err := mail.ParseAddress(address)
			if err != nil || recipient.Address != address || smtp == nil || smtp.smtpHost == "" || strings.TrimSpace(smtp.fromEmail) == "" {
				invalid = append(invalid, channel)
				continue
			}
		} else {
			u, err := url.Parse(address)
			if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || (u.Scheme != "https" && u.Scheme != "http") {
				invalid = append(invalid, channel)
				continue
			}
		}
		if channel == "escalation" {
			delay := parseAlertThreshold(getenv("MULTICA_ADMIN_ALERT_ESCALATION_MINUTES"), 15)
			if delay.Invalid {
				invalid = append(invalid, channel)
				continue
			}
			escalationMinutes = delay.Minutes
		}
		destinations = append(destinations, adminAlertDestination{channel, address, smtp})
	}
	return destinations, invalid, escalationMinutes
}

// EscalationMinutes exposes the active deployment delay without its destination.
func (s *AdminAlertService) EscalationMinutes() *int32 {
	if s.escalationMinutes == 0 {
		return nil
	}
	minutes := s.escalationMinutes
	return &minutes
}

func (s *AdminAlertService) AggregateNotificationsEnabled() bool { return s.notifyAggregates }

// StartDeliveries runs once before the detector starts. Keeping the first
// activation in PostgreSQL distinguishes old failures from restart catch-up.
func (s *AdminAlertService) StartDeliveries(ctx context.Context, getenv func(string) string, smtp *EmailService) ([]string, []string, error) {
	s.notifyAggregates = strings.TrimSpace(getenv("MULTICA_ADMIN_ALERT_NOTIFY_AGGREGATES")) == "true"
	s.groupByIssue = strings.TrimSpace(getenv("MULTICA_ADMIN_ALERT_GROUP_BY_ISSUE")) == "true"
	destinations, invalid, minutes := adminAlertDestinations(getenv, smtp)
	s.escalationMinutes = minutes
	if len(destinations) == 0 {
		return []string{}, invalid, nil
	}
	setup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	org, err := s.Queries.GetInternalOrganization(setup)
	if err != nil {
		return nil, nil, err
	}
	for _, d := range destinations {
		if err := s.Queries.EnableAdminAlertChannel(setup, db.EnableAdminAlertChannelParams{OrganizationID: org.ID, Channel: d.channel}); err != nil {
			return nil, nil, err
		}
		s.deliveryChannels = append(s.deliveryChannels, d.channel)
	}
	for _, d := range destinations {
		go d.run(ctx, s.Queries)
	}
	return s.deliveryChannels, invalid, nil
}

func (d adminAlertDestination) run(ctx context.Context, queries *db.Queries) {
	// One worker per configured destination. A slow SMTP relay cannot block
	// webhooks or the detector. Other API replicas take independent leases.
	for ctx.Err() == nil {
		work, err := d.processNext(ctx, queries)
		if err != nil && ctx.Err() == nil {
			slog.Warn("platform alert delivery queue unavailable", "channel", d.channel)
		}
		if err == nil && work {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
}

// Attempts count reservations so a worker crash cannot enable infinite retries.
var adminAlertRetrySeconds = [...]int32{15, 60, 300, 900}

func (d adminAlertDestination) processNext(ctx context.Context, queries *db.Queries) (bool, error) {
	claimCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	items, err := queries.ClaimAdminAlertDelivery(claimCtx, d.channel)
	cancel()
	if err != nil || len(items) == 0 {
		return false, err
	}
	// Every member shares the same lease, attempt count and outcome.
	item := items[0]
	result := db.SettleAdminAlertDeliveryParams{
		OrganizationID: item.OrganizationID, AlertIds: make([]pgtype.UUID, len(items)), Channel: item.Channel, Event: item.Event,
		LeaseToken: item.LeaseToken, Result: "delivered",
	}
	for i, member := range items {
		result.AlertIds[i] = member.AlertID
	}
	code := "lease_expired"
	if item.Attempts <= int32(len(adminAlertRetrySeconds)+1) {
		code = d.send(ctx, items)
	}
	if code != "" {
		result.ErrorCode = pgtype.Text{String: code, Valid: true}
		result.Result = "failed"
		if item.Attempts <= int32(len(adminAlertRetrySeconds)) && code != "rejected" {
			result.DelaySeconds = adminAlertRetrySeconds[item.Attempts-1]
			result.Result = "queued"
		}
	}
	// A graceful shutdown after a successful request should still record it.
	settleCtx, finish := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer finish()
	changed, err := queries.SettleAdminAlertDelivery(settleCtx, result)
	if err == nil && changed != int64(len(items)) {
		return true, errors.New("alert delivery lease lost")
	}
	return true, err
}

var adminAlertHTTP = &http.Client{
	Timeout:       5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (d adminAlertDestination) send(ctx context.Context, items []db.ClaimAdminAlertDeliveryRow) string {
	if len(items) == 0 || len(items) > 10 || !alertRuleValid(items[0].Rule) {
		return "rejected"
	}
	first := items[0]
	id := util.UUIDToString(first.ID)
	subject := fmt.Sprintf("[Multica] %s · %s · %s", first.Severity, first.Rule, first.Event)
	var text strings.Builder
	var events []map[string]string
	if len(items) > 1 {
		if !first.GroupID.Valid || !first.GroupSize.Valid || first.GroupSize.Int32 != int32(len(items)) {
			return "rejected"
		}
		id = util.UUIDToString(first.GroupID)
		subject += fmt.Sprintf(" · %d alerts", len(items))
		fmt.Fprintf(&text, "%s\nGroup ID %s", subject, id)
	} else {
		text.WriteString(subject)
	}
	for _, item := range items {
		if item.GroupID != first.GroupID || item.OrganizationID != first.OrganizationID || item.Channel != first.Channel ||
			item.Event != first.Event || item.Severity != first.Severity || item.Rule != first.Rule {
			return "rejected"
		}
		eventID, alert := util.UUIDToString(item.ID), util.UUIDToString(item.AlertID)
		path := "/admin/alerts/" + alert
		at := item.ObservedAt.Time.UTC().Format(time.RFC3339Nano)
		if d.channel == "webhook" || d.channel == "escalation" {
			events = append(events, map[string]string{"event_id": eventID, "alert_id": alert, "observed_at": at, "path": path})
		} else {
			fmt.Fprintf(&text, "\n%s\n%s\nEvent ID %s", at, path, eventID)
		}
	}
	var body map[string]any
	switch d.channel {
	case "webhook", "escalation":
		body = map[string]any{"event": first.Event, "severity": first.Severity, "rule": first.Rule}
		if len(events) == 1 {
			for key, value := range events[0] {
				body[key] = value
			}
		} else {
			body["group_id"], body["group_size"], body["events"] = id, len(events), events
		}
	case "wecom", "dingtalk":
		body = map[string]any{"msgtype": "text", "text": map[string]string{"content": text.String()}}
	case "feishu":
		body = map[string]any{"msg_type": "text", "content": map[string]string{"text": text.String()}}
	case "email":
		// Never use the development stdout fallback or a cloud mail API.
		if err := d.smtp.sendSMTP(d.address, subject, "<pre>"+html.EscapeString(text.String())+"</pre>"); err != nil {
			return "network"
		}
		return ""
	default:
		return "rejected"
	}
	data, err := json.Marshal(body)
	if err != nil {
		return "rejected"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.address, bytes.NewReader(data))
	if err != nil {
		return "rejected"
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", id)
	resp, err := adminAlertHTTP.Do(req)
	if err != nil {
		return "network"
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusTooManyRequests:
		return "rate_limited"
	case resp.StatusCode >= 500 || resp.StatusCode == http.StatusRequestTimeout:
		return "server_error"
	case resp.StatusCode < 200 || resp.StatusCode >= 300:
		return "rejected"
	case d.channel == "webhook" || d.channel == "escalation":
		return ""
	}
	// Robot APIs can return HTTP 200 even when the provider refused delivery.
	data, err = io.ReadAll(io.LimitReader(resp.Body, 8193))
	var reply struct {
		ErrCode *int `json:"errcode"`
		Code    *int `json:"code"`
	}
	if err != nil || len(data) > 8192 || json.Unmarshal(data, &reply) != nil {
		return "invalid_response"
	}
	code := reply.ErrCode
	if d.channel == "feishu" {
		code = reply.Code
	}
	if code == nil {
		return "invalid_response"
	}
	if *code != 0 {
		return "rejected"
	}
	return ""
}
