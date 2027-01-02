package handler

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestInstallationTelemetryManagedHeartbeatTransports(t *testing.T) {
	f, ctx, identity := managedConnectionScopeFixture(t)
	config := map[string]string{
		"MULTICA_INSTALLATION_TELEMETRY_ENABLED":    "true",
		"MULTICA_INSTALLATION_TELEMETRY_REPLICA_ID": "api1",
		"MULTICA_INSTALLATION_TELEMETRY_REPLICAS":   "api1",
	}
	httpAck := func() *int64 {
		t.Helper()
		var ack protocol.DaemonHeartbeatAckPayload
		f.call(t, f.token, "/api/daemon/heartbeat", map[string]any{"runtime_id": f.runtime}, f.h.DaemonHeartbeat).Want(200).JSON(&ack)
		return ack.ResourceSampleMinute
	}
	if httpAck() != nil {
		t.Fatal("disabled observer advertised collection")
	}
	enable := func() {
		t.Helper()
		s, err := service.NewInstallationTelemetry(f.h.Queries, f.h.TxStarter, auth.ManagedDeploymentID(), f.h.LivenessStore, func(k string) string { return config[k] })
		if err != nil {
			t.Fatal(err)
		}
		f.h.InstallationTelemetry = s
	}
	enable()
	if httpAck() != nil {
		t.Fatal("history alone allowed resource sampling")
	}
	config["MULTICA_INSTALLATION_RESOURCES_ENABLED"] = "true"
	enable()
	start := time.Now().Truncate(time.Minute).Unix()
	check := func(minute *int64) {
		t.Helper()
		if minute == nil || *minute < start || *minute%60 != 0 || *minute > time.Now().Unix() {
			t.Fatal("missing or invalid sampling minute")
		}
	}
	check(httpAck())
	ack, err := f.h.HandleDaemonWSHeartbeat(ctx, identity, f.runtime, false)
	if err != nil {
		t.Fatal(err)
	}
	check(ack.ResourceSampleMinute)
	ids := append(slices.Clone(identity.RuntimeIDs), f.runtime, uuid.NewString())
	batch, err := f.h.HandleDaemonWSHeartbeatBatch(ctx, identity, ids, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(batch.Acks) != len(identity.RuntimeIDs)+1 {
		t.Fatal("duplicate runtime was not coalesced")
	}
	for i, item := range batch.Acks {
		if i < len(identity.RuntimeIDs) {
			check(item.ResourceSampleMinute)
		} else if !item.RuntimeGone || item.ResourceSampleMinute != nil {
			t.Fatal("missing runtime permitted resource sampling")
		}
	}
	dbfx.Exec(t, "UPDATE installation_daemon_binding SET state='revoked' WHERE id=$1", f.binding)
	if ack, err := f.h.HandleDaemonWSHeartbeat(ctx, identity, f.runtime, false); err == nil || ack != nil {
		t.Fatal("revoked binding received an acknowledgement")
	}
}
