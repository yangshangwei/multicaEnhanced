package daemon

import (
	"context"
	"os"
	"sync"
	"time"
)

const resourceSamplingEnv = "MULTICA_DAEMON_RESOURCE_SAMPLING"

func resourceSamplingAllowed(store *ManagedCredentialStore) bool {
	return store != nil && store.Profile != "" && managedUUID.MatchString(store.DeploymentID) &&
		managedUUID.MatchString(store.UserID) && os.Getenv(resourceSamplingEnv) == store.DeploymentID+"/"+store.UserID+"/"+store.Profile
}

// Pin the originating transport before the HTTP request or WS handshake. An
// old ACK must never authorize sampling under a replacement binding.
type resourceSource struct {
	client     *Client
	credential ManagedDaemonCredential
	generation uint64
}

func (d *Daemon) resourceSource(runtimeID string) resourceSource {
	if d.managed == nil || d.managed.resources == nil || d.client.managed == nil || !managedUUID.MatchString(runtimeID) {
		return resourceSource{}
	}
	store := d.managed.store
	if !resourceSamplingAllowed(store) || store.Profile != d.cfg.Profile || store.DeploymentID != d.cfg.ManagementDeploymentID || store.ServerURL != d.cfg.ServerBaseURL {
		return resourceSource{}
	}
	registry := d.client.managed
	registry.mu.RLock()
	defer registry.mu.RUnlock()
	workspace, err := registry.workspaceLocked(registry.runtimes[runtimeID])
	if err != nil || workspace.credential.PrincipalUserID != store.UserID || workspace.credential.AuthVersion != store.AuthVersion {
		return resourceSource{}
	}
	return resourceSource{workspace.client, workspace.credential, registry.bindingGeneration}
}

func (d *Daemon) sendHeartbeat(ctx context.Context, runtimeID string) (*HeartbeatResponse, error) {
	source := d.resourceSource(runtimeID)
	ack, err := d.client.SendHeartbeat(ctx, runtimeID)
	if source.client != nil && ctx.Err() == nil {
		// Hint-triggered HTTP contexts expire immediately on return. Use the
		// daemon lifetime for the separate, bounded resource upload.
		d.offerResourceSample(d.recoveryContext(), source, runtimeID, ack)
	}
	return ack, err
}

// All workspaces and heartbeat transports on this installation share a
// single in-flight slot. A slow native call holds only that slot, never
// heartbeat processing, the credential lock, or the task claim loop.
type resourceSampler struct {
	now  func() time.Time
	read func(context.Context, string) resourceCounters

	mu         sync.Mutex
	minute     int64
	cancel     context.CancelFunc
	generation uint64
	previous   resourceCounters
}

func (d *Daemon) offerResourceSample(ctx context.Context, source resourceSource, runtimeID string, ack *HeartbeatResponse) {
	if source.client == nil || ctx.Err() != nil || source != d.resourceSource(runtimeID) || d.findRuntime(runtimeID) == nil {
		return
	}
	s := d.managed.resources
	s.mu.Lock()
	defer s.mu.Unlock()
	if ack == nil || ack.Status != "ok" || ack.RuntimeGone || (ack.RuntimeID != "" && ack.RuntimeID != runtimeID) || ack.ResourceSampleMinute == nil {
		s.previous = resourceCounters{}
		if s.cancel != nil {
			s.cancel()
		}
		return
	}
	minute := *ack.ResourceSampleMinute
	now := s.now()
	if minute <= s.minute || minute != now.Truncate(time.Minute).Unix() || s.cancel != nil {
		return
	}
	previous := s.previous
	if s.generation != source.generation {
		previous = resourceCounters{}
	}
	job, cancel := context.WithTimeout(ctx, min(5*time.Second, time.Unix(minute+60, 0).Sub(now)))
	s.minute, s.generation, s.cancel = minute, source.generation, cancel
	go func() {
		var next resourceCounters
		defer func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.previous = resourceCounters{}
			if job.Err() == nil {
				s.previous = next
			}
			cancel()
			s.cancel = nil
		}()
		current := func() bool {
			return job.Err() == nil && s.now().Truncate(time.Minute).Unix() == minute &&
				source == d.resourceSource(runtimeID) && d.findRuntime(runtimeID) != nil
		}
		if !current() {
			return
		}
		counters := s.read(job, d.cfg.WorkspacesRoot)
		if !current() {
			return
		}
		sample := counters.sample(previous)
		if sample.CPUBusyRatio != nil || sample.MemoryUsedRatio != nil || sample.DiskAvailableBytes != nil || sample.NetworkRXBytesPerSecond != nil {
			sample.Minute, sample.BindingEpoch = minute, source.credential.BindingEpoch
			path := "/api/daemon/runtimes/" + runtimeID + "/resource-samples"
			// Use the exact credential that authorized the snapshot. No retries,
			// discovery credential fallback, redirect, or response body logging.
			if err := source.client.postJSONWithToken(job, path, source.credential.DaemonToken, sample, nil); err != nil {
				return
			}
		}
		next = counters
	}()
}
