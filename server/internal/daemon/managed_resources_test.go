package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const (
	sampleDeploy       = "11111111-1111-4111-8111-111111111111"
	sampleUser         = "22222222-2222-4222-8222-222222222222"
	sampleWorkspace    = "33333333-3333-4333-8333-333333333333"
	sampleRuntime      = "44444444-4444-4444-8444-444444444444"
	otherSampleRuntime = "55555555-5555-4555-8555-555555555555"
	sampleOptIn        = sampleDeploy + "/" + sampleUser + "/example"
	sampleMinute       = int64(1800000000)
)

func sampleDaemon(t *testing.T, handler http.HandlerFunc) *Daemon {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	t.Setenv(resourceSamplingEnv, sampleOptIn)
	cfg := Config{ServerBaseURL: server.URL, ManagementDeploymentID: sampleDeploy, Profile: "example", WorkspacesRoot: t.TempDir(), HeartbeatInterval: time.Hour}
	d := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	d.rootCtx = t.Context()
	d.client.SetToken("mul_discovery_only")
	d.client.enableManagedTransport()
	store := &ManagedCredentialStore{DeploymentID: sampleDeploy, ServerURL: server.URL, UserID: sampleUser, AuthVersion: "1", Profile: "example"}
	d.managed = &managedDaemonLifecycle{store: store, resources: &resourceSampler{
		now: func() time.Time { return time.Unix(sampleMinute, 0) },
		read: func(_ context.Context, root string) resourceCounters {
			if root != cfg.WorkspacesRoot {
				t.Error("unexpected local volume")
			}
			return resourceCounters{memoryTotal: 10, memoryAvailable: 10}
		},
	}}
	cred := ManagedDaemonCredential{BindingID: "66666666-6666-4666-8666-666666666666", BindingEpoch: "7", CapabilityVersion: "1", DaemonToken: "mdt_sample", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339), PrincipalUserID: sampleUser, AuthVersion: "1"}
	if err := d.client.installManagedCredential(sampleWorkspace, cred); err != nil {
		t.Fatal(err)
	}
	runtimes := []Runtime{{ID: sampleRuntime}, {ID: otherSampleRuntime}}
	if err := d.client.recordManagedRegistration(sampleWorkspace, runtimes); err != nil {
		t.Fatal(err)
	}
	for _, r := range runtimes {
		d.runtimeIndex[r.ID] = r
	}
	return d
}

func waitSampleIdle(t *testing.T, d *Daemon) {
	t.Helper()
	s := d.managed.resources
	deadline := time.Now().Add(3 * time.Second)
	for {
		s.mu.Lock()
		idle := s.cancel == nil
		s.mu.Unlock()
		if idle {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("sampler did not release its slot")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestResourceSampleManagedHeartbeatTransports(t *testing.T) {
	for _, transport := range []string{"http", "single", "batch", "batch-unsubscribed"} {
		t.Run(transport, func(t *testing.T) {
			minute := sampleMinute
			ack := HeartbeatResponse{RuntimeID: sampleRuntime, Status: "ok", ResourceSampleMinute: &minute}
			received := make(chan protocol.InstallationResourceSample, 3)
			d := sampleDaemon(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer mdt_sample" {
					t.Error("incorrect credential")
					w.WriteHeader(403)
					return
				}
				if websocket.IsWebSocketUpgrade(r) {
					upgrader := websocket.Upgrader{}
					conn, err := upgrader.Upgrade(w, r, nil)
					if err != nil {
						t.Error(err)
						return
					}
					defer conn.Close()
					var msg protocol.Message
					if err := conn.ReadJSON(&msg); err != nil {
						t.Error(err)
						return
					}
					msg = protocol.Message{Type: protocol.EventDaemonHeartbeatAck, Payload: marshalRaw(ack)}
					if transport == "batch" {
						other := ack
						other.RuntimeID = otherSampleRuntime
						msg.Type = protocol.EventDaemonHeartbeatBatchAck
						msg.Payload = marshalRaw(protocol.DaemonHeartbeatBatchAckPayload{Acks: []HeartbeatResponse{ack, other, ack}})
					} else if transport == "batch-unsubscribed" {
						// This runtime is registered in the same workspace, but
						// wasn't included in this connection's runtime set.
						other := ack
						other.RuntimeID = otherSampleRuntime
						msg.Type = protocol.EventDaemonHeartbeatBatchAck
						msg.Payload = marshalRaw(protocol.DaemonHeartbeatBatchAckPayload{Acks: []HeartbeatResponse{other, ack}})
					}
					if err := conn.WriteJSON(msg); err != nil {
						t.Error(err)
						return
					}
					// Keep the connection alive through both runtime heartbeats.
					for {
						if _, _, err := conn.ReadMessage(); err != nil {
							return
						}
					}
				}
				if r.Method != http.MethodPost {
					t.Error("unexpected method")
				}
				switch r.URL.Path {
				case "/api/daemon/heartbeat":
					if err := json.NewEncoder(w).Encode(HeartbeatResponse{Status: "ok", ResourceSampleMinute: &minute}); err != nil {
						t.Error(err)
					}
				case "/api/daemon/runtimes/" + sampleRuntime + "/resource-samples":
					var body protocol.InstallationResourceSample
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					received <- body
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Error("resource sent to wrong destination")
					w.WriteHeader(404)
				}
			})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var wg sync.WaitGroup
			if transport == "http" {
				if d.runHeartbeatTick(ctx, sampleRuntime) {
					t.Fatal("HTTP heartbeat failed")
				}
			} else {
				workspace := d.client.managed.workspaces[sampleWorkspace]
				ids := []string{sampleRuntime, otherSampleRuntime}
				if transport == "batch-unsubscribed" {
					ids = ids[:1]
				}
				wg.Go(func() {
					_, _ = d.runTaskWakeupConnectionUsingTransport(ctx, workspace.client, workspace.rpc, &workspace.batchUnsupported, sampleWorkspace, ids, make(chan taskWakeup, 4), make(chan struct{}))
				})
			}
			select {
			case sample := <-received:
				if sample.BindingEpoch != "7" || sample.Version != 1 || sample.Minute != sampleMinute || sample.MemoryUsedRatio == nil || *sample.MemoryUsedRatio != 0 || sample.CPUBusyRatio != nil {
					t.Error("wrong scope or measurements")
				}
			case <-ctx.Done():
				t.Error("missing resource upload")
			}
			waitSampleIdle(t, d)
			cancel()
			wg.Wait()
			// A reconnect or HTTP fallback in the same minute must not resubmit.
			d.runHeartbeatTick(t.Context(), sampleRuntime)
			waitSampleIdle(t, d)
			if len(received) != 0 {
				t.Fatal("duplicate sample")
			}
		})
	}
}

func TestResourceSampleRequiresCurrentScopeAndOffer(t *testing.T) {
	d := sampleDaemon(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected upload"); w.WriteHeader(403) })
	var reads atomic.Int32
	d.managed.resources.read = func(context.Context, string) resourceCounters { reads.Add(1); return resourceCounters{memoryTotal: 1} }
	grant := d.resourceSource(sampleRuntime)
	if grant.client == nil {
		t.Fatal("invalid fixture grant")
	}
	minute := sampleMinute
	ack := HeartbeatResponse{Status: "ok", ResourceSampleMinute: &minute}
	attempt := func(resp *HeartbeatResponse) {
		d.offerResourceSample(t.Context(), grant, sampleRuntime, resp)
		waitSampleIdle(t, d)
		if reads.Load() != 0 {
			t.Fatal("read native resources without permission")
		}
	}
	for _, setting := range []string{"", "true", sampleOptIn + "-other", sampleUser + "/" + sampleDeploy + "/example"} {
		t.Setenv(resourceSamplingEnv, setting)
		attempt(&ack)
	}
	t.Setenv(resourceSamplingEnv, sampleOptIn)
	attempt(nil)
	attempt(&HeartbeatResponse{Status: "ok"})
	attempt(&HeartbeatResponse{Status: "error", ResourceSampleMinute: &minute})
	attempt(&HeartbeatResponse{Status: "ok", RuntimeGone: true, ResourceSampleMinute: &minute})
	attempt(&HeartbeatResponse{Status: "ok", RuntimeID: otherSampleRuntime, ResourceSampleMinute: &minute})
	for _, minute = range []int64{sampleMinute - 60, sampleMinute + 60, sampleMinute + 1} {
		attempt(&ack)
	}
	minute = sampleMinute
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	d.offerResourceSample(ctx, grant, sampleRuntime, &ack)
	workspace := d.client.managed.workspaces[sampleWorkspace]
	workspace.credential.ExpiresAt = time.Now().Add(-time.Second).Format(time.RFC3339)
	attempt(&ack)
	workspace.credential = grant.credential
	delete(d.runtimeIndex, sampleRuntime)
	attempt(&ack)
	d.runtimeIndex[sampleRuntime] = Runtime{ID: sampleRuntime}
	d.client.managed.runtimes[sampleRuntime] = sampleDeploy
	attempt(&ack)
	d.client.managed.runtimes[sampleRuntime] = sampleWorkspace
	d.managed = nil
	if d.resourceSource(sampleRuntime).client != nil || reads.Load() != 0 {
		t.Fatal("unmanaged source accepted")
	}
}

func TestResourceSampleSingleFlightAndRevocation(t *testing.T) {
	for _, reason := range []string{"rebind", "disconnect", "opt-out", "old-server", "late"} {
		t.Run(reason, func(t *testing.T) {
			d := sampleDaemon(t, func(w http.ResponseWriter, r *http.Request) { t.Error("obsolete sample uploaded"); w.WriteHeader(204) })
			s := d.managed.resources
			started, release := make(chan struct{}), make(chan struct{})
			var reads atomic.Int32
			s.read = func(context.Context, string) resourceCounters {
				if reads.Add(1) == 1 {
					close(started)
				}
				<-release
				return resourceCounters{memoryTotal: 1}
			}
			var now atomic.Int64
			now.Store(sampleMinute)
			s.now = func() time.Time { return time.Unix(now.Load(), 0) }
			minute := sampleMinute
			ack := HeartbeatResponse{Status: "ok", ResourceSampleMinute: &minute}
			grant := d.resourceSource(sampleRuntime)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var wg sync.WaitGroup
			for range 16 {
				wg.Go(func() { d.offerResourceSample(ctx, grant, sampleRuntime, &ack) })
			}
			wg.Wait()
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("no sampler started")
			}
			switch reason {
			case "disconnect":
				cancel()
			case "opt-out":
				t.Setenv(resourceSamplingEnv, "")
			case "old-server":
				d.offerResourceSample(ctx, grant, otherSampleRuntime, &HeartbeatResponse{Status: "ok"})
			case "late":
				now.Store(sampleMinute + 60)
			case "rebind":
				next := grant.credential
				next.BindingEpoch, next.DaemonToken = "8", "mdt_rebound"
				if err := d.client.installManagedCredential(sampleWorkspace, next); err != nil {
					t.Fatal(err)
				}
			}
			close(release)
			waitSampleIdle(t, d)
			if reads.Load() != 1 || s.previous.memoryTotal != 0 {
				t.Fatal("invalidated sample persisted or ran twice")
			}
		})
	}
}

func TestResourceSampleUploadFailureDoesNotInterruptHeartbeats(t *testing.T) {
	var uploads, beats atomic.Int32
	var minute atomic.Int64
	minute.Store(sampleMinute)
	d := sampleDaemon(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/daemon/heartbeat":
			beats.Add(1)
			m := minute.Load()
			if err := json.NewEncoder(w).Encode(HeartbeatResponse{Status: "ok", ResourceSampleMinute: &m}); err != nil {
				t.Error(err)
			}
		case "/api/daemon/runtimes/" + sampleRuntime + "/resource-samples":
			var body protocol.InstallationResourceSample
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			n := uploads.Add(1)
			if (body.CPUBusyRatio != nil) != (n == 3) {
				t.Error("wrong baseline after a rejected sample")
			}
			if n == 1 {
				http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Error("sample followed redirect")
		}
	})
	s := d.managed.resources
	s.now = func() time.Time { return time.Unix(minute.Load(), 0) }
	s.read = func(context.Context, string) resourceCounters {
		v := uint64(minute.Load())
		return resourceCounters{at: s.now(), cpu: &cpuTimes{v, v, v}, memoryTotal: 10}
	}
	for i := range 3 {
		for range 2 {
			if d.runHeartbeatTick(t.Context(), sampleRuntime) {
				t.Fatal("heartbeat failed")
			}
			waitSampleIdle(t, d)
		}
		if uploads.Load() != int32(i+1) || beats.Load() != 2*int32(i+1) {
			t.Fatal("wrong number of reports or heartbeats")
		}
		minute.Add(60)
	}
}

func TestResourceSampleTimeoutAndMixedWorkspaces(t *testing.T) {
	d := sampleDaemon(t, func(w http.ResponseWriter, r *http.Request) { t.Error("expired sample uploaded"); w.WriteHeader(204) })
	grant := d.resourceSource(sampleRuntime)
	cred := grant.credential
	cred.BindingID, cred.DaemonToken = sampleDeploy, "mdt_another"
	if err := d.client.installManagedCredential(sampleDeploy, cred); err != nil {
		t.Fatal(err)
	}
	d.client.managed.runtimes[otherSampleRuntime] = sampleDeploy
	s := d.managed.resources
	// The remaining time in the current UTC minute bounds a slow read.
	s.now = func() time.Time { return time.Unix(sampleMinute+59, 950_000_000) }
	var reads atomic.Int32
	s.read = func(ctx context.Context, _ string) resourceCounters {
		reads.Add(1)
		<-ctx.Done()
		return resourceCounters{memoryTotal: 1}
	}
	minute := sampleMinute
	offer := HeartbeatResponse{Status: "ok", ResourceSampleMinute: &minute}
	d.offerResourceSample(t.Context(), grant, otherSampleRuntime, &offer)
	d.offerResourceSample(t.Context(), grant, sampleRuntime, &offer)
	d.offerResourceSample(t.Context(), d.resourceSource(otherSampleRuntime), otherSampleRuntime, &offer)
	waitSampleIdle(t, d)
	if reads.Load() != 1 || s.previous.memoryTotal != 0 {
		t.Fatal("late or cross-workspace read survived")
	}
}

func TestResourceSampleMalformedOfferPreservesHeartbeat(t *testing.T) {
	for _, body := range []string{
		`{"status":"ok","server_capabilities":["rpc-v1"],"resource_sample_minute":"unexpected"}`,
		`{"status":"ok","server_capabilities":["rpc-v1"],"resource_sample_minute":9223372036854775808}`,
		`{"status":"ok","server_capabilities":["rpc-v1"],"resource_sample_minute":null}`,
	} {
		var ack HeartbeatResponse
		if err := json.Unmarshal([]byte(body), &ack); err != nil || ack.Status != "ok" || len(ack.ServerCapabilities) != 1 || ack.ResourceSampleMinute != nil {
			t.Fatal("invalid resource offer must not invalidate or authorize the heartbeat")
		}
	}
}
