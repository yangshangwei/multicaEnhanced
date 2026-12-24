package service

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/installation"
	"github.com/multica-ai/multica/server/internal/util"
)

func TestManagedInstallationHeartbeatCannotReplayOrCrossAccount(t *testing.T) {
	f := newInstallationFixture(t)
	inst, err := f.management.Enroll(f.ctx, f.challenge(t, InstallationChallengeParams{Purpose: "enroll", DesktopVersion: "0.4.40", OS: "macos"}))
	if err != nil {
		t.Fatal(err)
	}
	p := installation.Heartbeat{ProtocolVersion: "1", Purpose: "heartbeat", DeploymentID: f.management.DeploymentID, InstallationID: inst.InstallationID, UserID: util.UUIDToString(f.user), AuthVersion: "1", BootID: uuid.NewString(), Sequence: "1", ReportedAt: strconv.FormatInt(time.Now().Unix(), 10), DesktopVersion: "0.4.40", OS: "macos", Method: "POST", Path: "/api/installations/" + inst.InstallationID + "/heartbeat"}
	sign := func() installation.HeartbeatProof {
		raw, _ := json.Marshal(p)
		return installation.HeartbeatProof{SignaturePayload: base64.RawURLEncoding.EncodeToString(raw), Signature: base64.RawURLEncoding.EncodeToString(ed25519.Sign(f.private, raw))}
	}
	first, err := f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
	if err != nil || !first.Accepted {
		t.Fatalf("valid report: %+v %v", first, err)
	}
	f.fx.Exec(t, "UPDATE managed_installation SET client_seen_at=now()-interval '10 minutes' WHERE id=$1", inst.InstallationID)
	replay, err := f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
	if err != nil || replay.Accepted {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	if f.fx.Count(t, "SELECT count(*) FROM managed_installation WHERE id=$1 AND client_seen_at<now()-interval '9 minutes'", inst.InstallationID) != 1 {
		t.Fatal("replay refreshed liveness")
	}
	// A current credential version can safely continue the same client boot;
	// old-version requests still fail the account-version fence.
	f.fx.Exec(t, "UPDATE user_password_credential SET session_version=2 WHERE user_id=$1", f.user)
	f.ctx = auth.WithPasswordSession(context.Background(), auth.PasswordSession{UserID: util.UUIDToString(f.user), Version: 2, Kind: "jwt"})
	p.AuthVersion = "2"
	p.Sequence = "2"
	advanced, err := f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
	if err != nil || !advanced.Accepted {
		t.Fatalf("fresh login could not advance prior boot cursor: %+v %v", advanced, err)
	}
	p.UserID = uuid.NewString()
	p.Sequence = "2"
	if _, err = f.management.Heartbeat(f.ctx, inst.InstallationID, sign()); err == nil {
		t.Fatal("key proof replaced session principal")
	}
	p.UserID = util.UUIDToString(f.user)
	p.Sequence = "3"
	p.ReportedAt = strconv.FormatInt(time.Now().Add(-15*time.Minute).Unix(), 10)
	slowClock, err := f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
	if err != nil || !slowClock.Accepted {
		t.Fatalf("-15m clock skew report rejected: %+v %v", slowClock, err)
	}
	p.Sequence = "4"
	p.ReportedAt = strconv.FormatInt(time.Now().Add(15*time.Minute).Unix(), 10)
	fastClock, err := f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
	if err != nil || !fastClock.Accepted {
		t.Fatalf("+15m clock skew report rejected: %+v %v", fastClock, err)
	}
	for _, tc := range []struct {
		name     string
		sequence string
		offset   time.Duration
	}{
		{name: "stale past report (-19m)", sequence: "5", offset: -19 * time.Minute},
		{name: "stale future report (+16m)", sequence: "6", offset: 16 * time.Minute},
	} {
		p.Sequence = tc.sequence
		p.ReportedAt = strconv.FormatInt(time.Now().Add(tc.offset).Unix(), 10)
		_, err = f.management.Heartbeat(f.ctx, inst.InstallationID, sign())
		var pe *PlatformAdminError
		if !errors.As(err, &pe) || pe.Status != 400 || pe.Code != "installation_report_stale" {
			t.Fatalf("%s: expected 400 installation_report_stale, got %v", tc.name, err)
		}
	}
}
