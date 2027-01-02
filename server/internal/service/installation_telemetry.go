package service

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	telemetryFlushInterval = 5 * time.Second
	telemetryBufferLimit   = 10000
	telemetryFreshness     = RuntimeClaimFreshnessSeconds * time.Second
)

type telemetryBinding struct {
	id    pgtype.UUID
	epoch int64
}

type telemetryHeartbeat struct {
	runtime, user, workspace pgtype.UUID
	daemon                   string
	version                  int64
	at                       time.Time
}

// InstallationTelemetry is an optional observer. No telemetry I/O runs in a
// heartbeat request, including when the receiver cannot keep up.
type InstallationTelemetry struct {
	queries              *db.Queries
	tx                   TxStarter
	liveness             AdminAlertLiveness
	deployment, instance pgtype.UUID
	replica              string
	replicas             []string
	resources            bool

	mu       sync.Mutex
	pending  map[telemetryBinding]telemetryHeartbeat
	overflow bool
}

func NewInstallationTelemetry(q *db.Queries, tx TxStarter, deployment string, liveness AdminAlertLiveness, getenv func(string) string) (*InstallationTelemetry, error) {
	if getenv("MULTICA_INSTALLATION_TELEMETRY_ENABLED") != "true" {
		return nil, nil
	}
	id, err := util.ParseUUID(deployment)
	if err != nil || id.Bytes == uuid.Nil {
		return nil, errors.New("installation telemetry requires a deployment")
	}
	replica := getenv("MULTICA_INSTALLATION_TELEMETRY_REPLICA_ID")
	ids := strings.Split(getenv("MULTICA_INSTALLATION_TELEMETRY_REPLICAS"), ",")
	if len(ids) > 64 || !slices.Contains(ids, replica) {
		return nil, errors.New("installation telemetry requires a listed receiver")
	}
	valid := regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}$`)
	slices.Sort(ids)
	for i, name := range ids {
		if !valid.MatchString(name) || (i > 0 && name == ids[i-1]) {
			return nil, errors.New("installation telemetry requires unique receiver IDs")
		}
	}
	return &InstallationTelemetry{
		queries: q, tx: tx, deployment: id, liveness: liveness, instance: pgtype.UUID{Bytes: uuid.New(), Valid: true},
		replica: replica, replicas: ids, resources: getenv("MULTICA_INSTALLATION_RESOURCES_ENABLED") == "true",
		pending: make(map[telemetryBinding]telemetryHeartbeat),
	}, nil
}

func (s *InstallationTelemetry) ResourcesEnabled() bool {
	return s != nil && s.resources
}

// ObserveHeartbeat runs after managed authorization and successful liveness
// recording on both transports. A legacy namespace has no binding to observe.
func (s *InstallationTelemetry) ObserveHeartbeat(ctx context.Context, rt db.AgentRuntime) *int64 {
	if s == nil {
		return nil
	}
	source, ok := auth.PasswordSessionFromContext(ctx)
	if !ok || source.Kind != "daemon_token" || source.BindingID == "" || source.BindingEpoch <= 0 || source.Version <= 0 ||
		!rt.ID.Valid || !rt.OwnerID.Valid || !rt.WorkspaceID.Valid || !rt.DaemonID.Valid || rt.DaemonID.String == "" ||
		source.UserID != util.UUIDToString(rt.OwnerID) || source.WorkspaceID != util.UUIDToString(rt.WorkspaceID) || source.DaemonID != rt.DaemonID.String {
		return nil
	}
	bindingID, err := util.ParseUUID(source.BindingID)
	if err != nil {
		return nil
	}
	key := telemetryBinding{bindingID, source.BindingEpoch}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if _, exists := s.pending[key]; !exists && len(s.pending) >= telemetryBufferLimit {
		s.overflow = true
		return nil
	}
	s.pending[key] = telemetryHeartbeat{rt.ID, rt.OwnerID, rt.WorkspaceID, source.DaemonID, source.Version, now}
	if !s.resources {
		return nil
	}
	minute := now.Truncate(time.Minute).Unix()
	return &minute
}

// Run publishes this receiver's watermark even when no daemon is connected.
// The independent scanner may fall behind without delaying the next flush.
func (s *InstallationTelemetry) Run(ctx context.Context) {
	scans := make(chan pgtype.UUID, 1)
	go s.runScans(ctx, scans)
	ticker := time.NewTicker(telemetryFlushInterval)
	defer ticker.Stop()
	for {
		flushCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		org, err := s.flush(flushCtx)
		cancel()
		if err != nil && ctx.Err() == nil {
			slog.Warn("installation telemetry receiver unavailable")
		}
		// Let all receivers cross the new minute before testing for silence.
		if org.Valid && time.Now().UTC().Second() >= 10 {
			select {
			case scans <- org:
			default:
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *InstallationTelemetry) flush(ctx context.Context) (pgtype.UUID, error) {
	clock, err := s.queries.GetInstallationTelemetryClock(ctx)
	if err != nil {
		s.mu.Lock()
		s.overflow = true
		s.mu.Unlock()
		return pgtype.UUID{}, err
	}
	s.mu.Lock()
	// Database and API wall clocks can differ. Project the monotonic age
	// of each original receipt onto the same clock used for binding times,
	// receiver progress and observation. Never treat flush as receipt.
	anchor := time.Now()
	beats, overflow := s.pending, s.overflow
	s.pending = make(map[telemetryBinding]telemetryHeartbeat)
	s.overflow = false
	s.mu.Unlock()

	p := db.FlushInstallationTelemetryHeartbeatsParams{OrganizationID: clock.OrganizationID, DeploymentID: s.deployment}
	for k, b := range beats {
		p.BindingIds = append(p.BindingIds, k.id)
		p.BindingEpochs = append(p.BindingEpochs, k.epoch)
		p.RuntimeIds = append(p.RuntimeIds, b.runtime)
		p.UserIds = append(p.UserIds, b.user)
		p.WorkspaceIds = append(p.WorkspaceIds, b.workspace)
		p.DaemonIds = append(p.DaemonIds, b.daemon)
		p.AuthVersions = append(p.AuthVersions, b.version)
		p.Heartbeats = append(p.Heartbeats, pgtype.Timestamptz{Time: clock.ReceivedThrough.Time.Add(-anchor.Sub(b.at)), Valid: true})
	}
	err = WithRuntimeResourceTransaction(ctx, s.tx, s.queries, func(q *db.Queries) error {
		if err := q.EnsureInstallationTelemetryState(ctx, db.EnsureInstallationTelemetryStateParams{OrganizationID: clock.OrganizationID, DeploymentID: s.deployment}); err != nil {
			return err
		}
		var n int64
		if len(beats) > 0 {
			var err error
			n, err = q.FlushInstallationTelemetryHeartbeats(ctx, p)
			if err != nil {
				return err
			}
		}
		return q.RecordInstallationTelemetryReceiver(ctx, db.RecordInstallationTelemetryReceiverParams{
			OrganizationID: clock.OrganizationID, DeploymentID: s.deployment, ReplicaID: s.replica, InstanceID: s.instance,
			ExpectedReplicas: s.replicas, ReceivedThrough: clock.ReceivedThrough, Continuous: !overflow && n == int64(len(beats)),
		})
	})
	if err != nil {
		// Never advertise a continuous interval over a dropped or failed batch.
		s.mu.Lock()
		s.overflow = true
		s.mu.Unlock()
	}
	return clock.OrganizationID, err
}
