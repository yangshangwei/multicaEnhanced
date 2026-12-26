package auth

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type PasswordSession struct {
	ExpiresAt    time.Time
	UserID       string
	Version      int64
	Kind         string
	SessionOnly  bool
	Setup        bool
	Change       bool
	WorkspaceID  string
	DaemonID     string
	BindingID    string
	BindingEpoch int64
}
type passwordSessionKey struct{}

func WithPasswordSession(ctx context.Context, s PasswordSession) context.Context {
	return context.WithValue(ctx, passwordSessionKey{}, s)
}

func PasswordSessionFromContext(ctx context.Context) (PasswordSession, bool) {
	s, ok := ctx.Value(passwordSessionKey{}).(PasswordSession)
	return s, ok
}

var ErrPasswordSession = errors.New("session is no longer valid")

func ClaimVersion(claims jwt.MapClaims) int64 {
	switch v := claims["auth_version"].(type) {
	case json.Number:
		n, e := strconv.ParseInt(string(v), 10, 64)
		if e == nil && n > 0 {
			return n
		}
	case float64:
		if v > 0 && v < 9223372036854775807 && v == float64(int64(v)) {
			return int64(v)
		}
	}
	return 0
}

// CheckPasswordVersion validates the requested subject and preserves any managed
// binding from the current authentication context for existing request callers.
func CheckPasswordVersion(ctx context.Context, q *db.Queries, userID string, version int64) (db.UserPasswordCredential, error) {
	var source *PasswordSession
	if session, ok := PasswordSessionFromContext(ctx); ok {
		source = &session
	}
	return checkPasswordVersion(ctx, q, userID, version, source)
}

// CheckPasswordSessionVersion validates only the explicitly supplied verified
// session. Retained authority checks must use their own session metadata rather
// than inheriting a different consumer's managed binding from ctx.
func CheckPasswordSessionVersion(ctx context.Context, q *db.Queries, session PasswordSession) (db.UserPasswordCredential, error) {
	return checkPasswordVersion(ctx, q, session.UserID, session.Version, &session)
}

func checkPasswordVersion(ctx context.Context, q *db.Queries, userID string, version int64, source *PasswordSession) (db.UserPasswordCredential, error) {
	if q == nil {
		return db.UserPasswordCredential{}, errors.New("authentication database unavailable")
	}
	id, err := util.ParseUUID(userID)
	if err != nil {
		return db.UserPasswordCredential{}, ErrPasswordSession
	}
	user, err := q.GetUser(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && user.DisabledAt.Valid {
		return db.UserPasswordCredential{}, ErrPasswordSession
	}
	if err != nil {
		return db.UserPasswordCredential{}, err
	}
	c, err := q.GetPasswordCredential(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, ErrPasswordSession
	}
	if err != nil {
		return c, err
	}
	if version <= 0 || c.SessionVersion != version || c.MustChangePassword {
		return c, ErrPasswordSession
	}
	if source != nil && source.BindingID != "" {
		if source.UserID != userID || source.Version != version {
			return c, ErrPasswordSession
		}
		if err := CheckManagedBinding(ctx, q, *source); err != nil {
			return c, err
		}
	}
	return c, nil
}

func CheckPasswordJWT(ctx context.Context, q *db.Queries, claims jwt.MapClaims) (PasswordSession, error) {
	id, _ := claims["sub"].(string)
	s := PasswordSession{UserID: id, Version: ClaimVersion(claims), Kind: "jwt"}
	if value, present := claims["session_only"]; present {
		var ok bool
		s.SessionOnly, ok = value.(bool)
		if !ok {
			return s, ErrPasswordSession
		}
	}
	if expiry, err := claims.GetExpirationTime(); err == nil && expiry != nil {
		s.ExpiresAt = expiry.Time
	}
	uid, err := util.ParseUUID(id)
	if err != nil {
		return s, ErrPasswordSession
	}
	if q == nil {
		return s, errors.New("authentication database unavailable")
	}
	user, err := q.GetUser(ctx, uid)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && user.DisabledAt.Valid {
		return s, ErrPasswordSession
	}
	if err != nil {
		return s, err
	}
	c, err := q.GetPasswordCredential(ctx, uid)
	if err == nil {
		if s.Version <= 0 || s.Version != c.SessionVersion {
			return s, ErrPasswordSession
		}
		s.Change = c.MustChangePassword
		return s, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return s, err
	}
	// Re-read after the missing credential result so a completed legacy
	// disable/restore cannot be combined with an earlier unrevoked user row.
	user, err = q.GetUser(ctx, uid)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (user.DisabledAt.Valid || user.LegacyPasswordSessionsRevokedAt.Valid) {
		return s, ErrPasswordSession
	}
	if err != nil {
		return s, err
	}
	cutoff, deadline, err := PasswordMigrationWindow()
	if err != nil {
		return s, err
	}
	issued, e1 := claims.GetIssuedAt()
	expiry, e2 := claims.GetExpirationTime()
	now := time.Now()
	if cutoff.IsZero() || e1 != nil || e2 != nil || issued == nil || expiry == nil || issued.Time.After(now) || !issued.Time.Before(cutoff) || !now.Before(expiry.Time) || !now.Before(deadline) || s.Version != 0 {
		return s, ErrPasswordSession
	}
	s.Setup = true
	return s, nil
}

func (s PasswordSession) Allows(method, path string) bool {
	if !s.Setup && !s.Change {
		return true
	}
	if method == "GET" && path == "/api/me" || method == "POST" && path == "/auth/logout" {
		return true
	}
	return method == "POST" && (s.Setup && path == "/api/me/password/setup" || s.Change && path == "/api/me/password/change")
}

// LockPasswordSession fences minting against concurrent password changes. Call
// inside the transaction that persists the new credential, using its queries.
func LockPasswordSession(ctx context.Context, q *db.Queries) (PasswordSession, error) {
	s, ok := PasswordSessionFromContext(ctx)
	if !ok || s.Setup || s.Change || s.Version <= 0 {
		return s, ErrPasswordSession
	}
	id, err := util.ParseUUID(s.UserID)
	if err != nil {
		return s, ErrPasswordSession
	}
	if _, err = q.LockPasswordUser(ctx, id); err != nil {
		return s, err
	}
	_, err = CheckPasswordVersion(ctx, q, s.UserID, s.Version)
	return s, err
}
