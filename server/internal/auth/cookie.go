package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	AuthCookieName           = "multica_auth"
	CSRFCookieName           = "multica_csrf"
	defaultAuthTokenTTL      = 30 * 24 * time.Hour // 30 days
	defaultShortAuthTokenTTL = 24 * time.Hour      // 24 hours
)

var (
	ipCookieDomainWarnOnce  sync.Once
	authTokenTTLOnce        sync.Once
	authTokenTTLCached      time.Duration
	shortAuthTokenTTLOnce   sync.Once
	shortAuthTokenTTLCached time.Duration
)

// parseAuthTokenTTL parses a raw AUTH_TOKEN_TTL value into a duration.
// It first tries time.ParseDuration (e.g. "8760h", "720h30m"), then falls
// back to parsing as integer seconds. Returns the parsed duration and true
// on success; zero and false when the input is empty or invalid.
func parseAuthTokenTTL(raw string) (time.Duration, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, false
	}

	// Try Go duration string first (e.g. "8760h", "720h30m").
	if d, err := time.ParseDuration(raw); err == nil {
		if d <= 0 {
			return 0, false
		}
		if d > 10*365*24*time.Hour {
			slog.Warn("AUTH_TOKEN_TTL exceeds 10 years; accepting but verify this is intentional",
				"value", raw, "hours", d.Hours())
		}
		return d, true
	}

	// Fall back to plain integer seconds.
	secs, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || secs <= 0 {
		return 0, false
	}
	if secs > int64(math.MaxInt64/int64(time.Second)) {
		return 0, false
	}
	d := time.Duration(secs) * time.Second
	if d > 10*365*24*time.Hour {
		slog.Warn("AUTH_TOKEN_TTL exceeds 10 years; accepting but verify this is intentional",
			"value", raw, "hours", d.Hours())
	}
	return d, true
}

// AuthTokenTTL returns the configured auth token lifetime. It reads the
// AUTH_TOKEN_TTL environment variable (Go duration string or integer seconds) on first call and caches
// the result. When the variable is unset or invalid the default of 30 days
// is used.
func AuthTokenTTL() time.Duration {
	authTokenTTLOnce.Do(func() {
		raw := os.Getenv("AUTH_TOKEN_TTL")
		if ttl, ok := parseAuthTokenTTL(raw); ok {
			authTokenTTLCached = ttl
			slog.Info("auth token TTL configured", "seconds", int(ttl.Seconds()))
			return
		}
		authTokenTTLCached = defaultAuthTokenTTL
		if strings.TrimSpace(raw) != "" {
			slog.Warn("AUTH_TOKEN_TTL is not a valid duration or positive integer; using default",
				"value", raw, "default_seconds", int(defaultAuthTokenTTL.Seconds()))
		}
	})
	return authTokenTTLCached
}

func resolveShortAuthTokenTTL(raw string, maxTTL time.Duration) time.Duration {
	ttl := defaultShortAuthTokenTTL
	if parsed, ok := parseAuthTokenTTL(raw); ok {
		ttl = parsed
		slog.Info("short auth token TTL configured", "seconds", int(ttl.Seconds()))
	} else if strings.TrimSpace(raw) != "" {
		slog.Warn("AUTH_SHORT_TOKEN_TTL is not a valid duration or positive integer; using default",
			"value", raw, "default_seconds", int(defaultShortAuthTokenTTL.Seconds()))
	}
	if maxTTL > 0 && ttl > maxTTL {
		slog.Warn("AUTH_SHORT_TOKEN_TTL exceeds AUTH_TOKEN_TTL; capping at AUTH_TOKEN_TTL",
			"short_seconds", int(ttl.Seconds()), "max_seconds", int(maxTTL.Seconds()))
		return maxTTL
	}
	return ttl
}

// ShortAuthTokenTTL returns the configured short-lived auth token lifetime
// used when a user signs in without requesting a persistent session
// (remember_me=false). It reads AUTH_SHORT_TOKEN_TTL (Go duration string or
// integer seconds) on first call and caches the result, defaulting to 24 hours
// and never exceeding AuthTokenTTL().
func ShortAuthTokenTTL() time.Duration {
	shortAuthTokenTTLOnce.Do(func() {
		shortAuthTokenTTLCached = resolveShortAuthTokenTTL(os.Getenv("AUTH_SHORT_TOKEN_TTL"), AuthTokenTTL())
	})
	if full := AuthTokenTTL(); shortAuthTokenTTLCached > full {
		return full
	}
	return shortAuthTokenTTLCached
}

// cookieDomain returns the trimmed COOKIE_DOMAIN env value, or "" if it looks
// like an IP address. RFC 6265 §4.1.2.3 forbids IP literals in the cookie
// Domain attribute, so browsers silently drop Set-Cookie headers that carry
// one. An IP value here is almost always a misconfiguration.
func cookieDomain() string {
	raw := strings.TrimSpace(os.Getenv("COOKIE_DOMAIN"))
	if raw == "" {
		return ""
	}
	// A leading dot ("." for subdomain matching) is legal syntax but doesn't
	// change whether the remainder is an IP literal.
	if ip := net.ParseIP(strings.TrimPrefix(raw, ".")); ip != nil {
		ipCookieDomainWarnOnce.Do(func() {
			slog.Warn(
				"COOKIE_DOMAIN looks like an IP address; ignoring. RFC 6265 forbids IP literals in the cookie Domain attribute, so browsers would drop the Set-Cookie. Leave COOKIE_DOMAIN empty for single-host deployments, or use a real domain.",
				"value", raw,
			)
		})
		return ""
	}
	return raw
}

// isSecureCookie reports whether session cookies should carry the Secure flag.
// Derived from the scheme of FRONTEND_ORIGIN — browsers silently drop Secure
// cookies received on a plain-HTTP page, so the flag has to track the actual
// user-facing scheme rather than a coarser environment name.
func isSecureCookie() bool {
	raw := strings.TrimSpace(os.Getenv("FRONTEND_ORIGIN"))
	if raw == "" {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Scheme, "https")
}

// generateCSRFToken creates a CSRF token bound to the auth token via HMAC.
// Format: hex(nonce) + "." + hex(HMAC-SHA256(nonce, authToken)).
// This ensures an attacker who can write cookies on a subdomain cannot forge
// a valid CSRF token without knowing the auth token.
func generateCSRFToken(authToken string) (string, error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	nonceHex := hex.EncodeToString(nonce)

	mac := hmac.New(sha256.New, []byte(authToken))
	mac.Write(nonce)
	sig := hex.EncodeToString(mac.Sum(nil))

	return nonceHex + "." + sig, nil
}

// SetAuthCookies sets the persistent HttpOnly auth cookie and readable CSRF cookie on the response.
func SetAuthCookies(w http.ResponseWriter, token string) error {
	return SetAuthCookiesWithOptions(w, token, AuthTokenTTL(), true)
}

// SetAuthCookiesWithOptions sets the HttpOnly auth cookie and readable CSRF cookie.
// When persistent is true, MaxAge and Expires are set using ttl.
// When persistent is false, MaxAge and Expires are omitted so browsers treat
// them as session cookies cleared on browser close while the JWT enforces ttl.
func SetAuthCookiesWithOptions(w http.ResponseWriter, token string, ttl time.Duration, persistent bool) error {
	secure := isSecureCookie()
	domain := cookieDomain()

	csrfToken, err := generateCSRFToken(token)
	if err != nil {
		return err
	}

	authCookie := &http.Cookie{
		Name:     AuthCookieName,
		Value:    token,
		Path:     "/",
		Domain:   domain,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	}
	csrfCookie := &http.Cookie{
		Name:     CSRFCookieName,
		Value:    csrfToken,
		Path:     "/",
		Domain:   domain,
		HttpOnly: false,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	}

	if persistent {
		now := time.Now()
		maxAge := int(ttl.Seconds())
		expires := now.Add(ttl)
		authCookie.MaxAge = maxAge
		authCookie.Expires = expires
		csrfCookie.MaxAge = maxAge
		csrfCookie.Expires = expires
	}

	http.SetCookie(w, authCookie)
	http.SetCookie(w, csrfCookie)

	return nil
}

// ClearAuthCookies removes the auth and CSRF cookies.
func ClearAuthCookies(w http.ResponseWriter) {
	domain := cookieDomain()
	secure := isSecureCookie()

	http.SetCookie(w, &http.Cookie{
		Name:     AuthCookieName,
		Value:    "",
		Path:     "/",
		Domain:   domain,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	})

	http.SetCookie(w, &http.Cookie{
		Name:     CSRFCookieName,
		Value:    "",
		Path:     "/",
		Domain:   domain,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: false,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	})
}

// ValidateCSRF checks the X-CSRF-Token header against the auth cookie.
// The CSRF token is HMAC-signed with the auth token, so the server verifies
// the signature rather than simply comparing cookie == header.
// Returns true if validation passes (including for safe methods that don't need CSRF).
func ValidateCSRF(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}

	csrfHeader := r.Header.Get("X-CSRF-Token")
	if csrfHeader == "" {
		return false
	}

	authCookie, err := r.Cookie(AuthCookieName)
	if err != nil || authCookie.Value == "" {
		return false
	}

	parts := strings.SplitN(csrfHeader, ".", 2)
	if len(parts) != 2 {
		return false
	}

	nonce, err := hex.DecodeString(parts[0])
	if err != nil {
		return false
	}

	expectedSig, err := hex.DecodeString(parts[1])
	if err != nil {
		return false
	}

	mac := hmac.New(sha256.New, []byte(authCookie.Value))
	mac.Write(nonce)
	return hmac.Equal(mac.Sum(nil), expectedSig)
}
