package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestIsSecureCookie(t *testing.T) {
	cases := []struct {
		name           string
		frontendOrigin string
		want           bool
	}{
		{"https origin → Secure", "https://app.example.com", true},
		{"https with port", "https://app.example.com:8443", true},
		{"http origin → not Secure", "http://192.168.5.5:13000", false},
		{"http localhost → not Secure", "http://localhost:3000", false},
		{"empty → not Secure", "", false},
		{"malformed → not Secure", "::not-a-url", false},
		{"uppercase scheme still matches", "HTTPS://app.example.com", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FRONTEND_ORIGIN", tc.frontendOrigin)
			if got := isSecureCookie(); got != tc.want {
				t.Errorf("isSecureCookie() = %v, want %v (FRONTEND_ORIGIN=%q)", got, tc.want, tc.frontendOrigin)
			}
		})
	}
}

func TestCookieDomain(t *testing.T) {
	cases := []struct {
		name string
		env  string
		want string
	}{
		{"empty", "", ""},
		{"whitespace only", "   ", ""},
		{"real domain", ".example.com", ".example.com"},
		{"bare domain", "example.com", "example.com"},
		{"IPv4 rejected", "192.168.5.5", ""},
		{"IPv4 with leading dot rejected", ".192.168.5.5", ""},
		{"IPv6 rejected", "::1", ""},
		{"IPv6 bracketed is not a valid IP literal → passthrough", "[::1]", "[::1]"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("COOKIE_DOMAIN", tc.env)
			if got := cookieDomain(); got != tc.want {
				t.Errorf("cookieDomain() = %q, want %q (COOKIE_DOMAIN=%q)", got, tc.want, tc.env)
			}
		})
	}
}

// TestSetAuthCookies_HTTPSelfHost covers the exact misconfiguration that
// shipped to users on LAN self-host: COOKIE_DOMAIN=<ip> + HTTP FRONTEND_ORIGIN.
// The cookie must land with no Domain attribute and Secure=false so browsers
// actually store it.
func TestSetAuthCookies_HTTPSelfHost(t *testing.T) {
	t.Setenv("FRONTEND_ORIGIN", "http://192.168.5.5:13000")
	t.Setenv("COOKIE_DOMAIN", "192.168.5.5")

	rec := httptest.NewRecorder()
	if err := SetAuthCookies(rec, "test-token"); err != nil {
		t.Fatalf("SetAuthCookies: %v", err)
	}

	cookies := rec.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("expected 2 cookies (auth + csrf), got %d", len(cookies))
	}
	for _, c := range cookies {
		if c.Secure {
			t.Errorf("cookie %q has Secure=true on HTTP origin; browser would reject it", c.Name)
		}
		if c.Domain != "" {
			t.Errorf("cookie %q has Domain=%q; IP-address Domain would be rejected by the browser (RFC 6265)", c.Name, c.Domain)
		}
	}
}

func TestParseAuthTokenTTL(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		wantDur time.Duration
		wantOK  bool
	}{
		{"empty string", "", 0, false},
		{"valid 3600", "3600", time.Hour, true},
		{"valid 86400", "86400", 24 * time.Hour, true},
		{"negative", "-100", 0, false},
		{"zero", "0", 0, false},
		{"non-numeric", "abc", 0, false},
		{"whitespace trimmed", " 7200 ", 2 * time.Hour, true},
		{"duration hours", "8760h", 8760 * time.Hour, true},
		{"duration compound", "720h30m", 720*time.Hour + 30*time.Minute, true},
		{"duration minutes", "90m", 90 * time.Minute, true},
		{"duration negative", "-1h", 0, false},
		{"duration zero", "0s", 0, false},
		{"integer overflow", "9999999999", 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := parseAuthTokenTTL(tc.raw)
			if ok != tc.wantOK || got != tc.wantDur {
				t.Errorf("parseAuthTokenTTL(%q) = (%v, %v), want (%v, %v)", tc.raw, got, ok, tc.wantDur, tc.wantOK)
			}
		})
	}
}

func TestSetAuthCookies_HTTPSProduction(t *testing.T) {
	t.Setenv("FRONTEND_ORIGIN", "https://app.example.com")
	t.Setenv("COOKIE_DOMAIN", "app.example.com")

	rec := httptest.NewRecorder()
	if err := SetAuthCookies(rec, "test-token"); err != nil {
		t.Fatalf("SetAuthCookies: %v", err)
	}

	for _, c := range rec.Result().Cookies() {
		if !c.Secure {
			t.Errorf("cookie %q missing Secure flag on HTTPS origin", c.Name)
		}
		if c.Domain != "app.example.com" {
			t.Errorf("cookie %q Domain = %q, want %q", c.Name, c.Domain, "app.example.com")
		}
	}
}

func resetAuthTokenTTLsForTest(t *testing.T) {
	t.Helper()
	prevAuth := authTokenTTLCached
	prevShort := shortAuthTokenTTLCached
	authTokenTTLOnce = sync.Once{}
	authTokenTTLCached = 0
	shortAuthTokenTTLOnce = sync.Once{}
	shortAuthTokenTTLCached = 0
	t.Cleanup(func() {
		authTokenTTLOnce = sync.Once{}
		authTokenTTLCached = prevAuth
		shortAuthTokenTTLOnce = sync.Once{}
		shortAuthTokenTTLCached = prevShort
	})
}

func TestShortAuthTokenTTL(t *testing.T) {
	cases := []struct {
		name     string
		fullEnv  string
		shortEnv string
		want     time.Duration
	}{
		{name: "default 24h", fullEnv: "", shortEnv: "", want: 24 * time.Hour},
		{name: "custom duration", fullEnv: "", shortEnv: "12h", want: 12 * time.Hour},
		{name: "custom integer seconds", fullEnv: "", shortEnv: "3600", want: time.Hour},
		{name: "invalid env falls back to default", fullEnv: "", shortEnv: "not-a-duration", want: 24 * time.Hour},
		{name: "capped at AUTH_TOKEN_TTL when custom short exceeds full", fullEnv: "8h", shortEnv: "48h", want: 8 * time.Hour},
		{name: "default 24h capped when AUTH_TOKEN_TTL is shorter", fullEnv: "6h", shortEnv: "", want: 6 * time.Hour},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resetAuthTokenTTLsForTest(t)
			t.Setenv("AUTH_TOKEN_TTL", tc.fullEnv)
			t.Setenv("AUTH_SHORT_TOKEN_TTL", tc.shortEnv)

			if got := ShortAuthTokenTTL(); got != tc.want {
				t.Fatalf("ShortAuthTokenTTL() = %v, want %v (AUTH_TOKEN_TTL=%q, AUTH_SHORT_TOKEN_TTL=%q)", got, tc.want, tc.fullEnv, tc.shortEnv)
			}
		})
	}
}

func TestSetAuthCookiesWithOptions(t *testing.T) {
	t.Setenv("FRONTEND_ORIGIN", "https://app.example.com")
	t.Setenv("COOKIE_DOMAIN", "app.example.com")

	t.Run("persistent", func(t *testing.T) {
		ttl := 12 * time.Hour
		before := time.Now()
		rec := httptest.NewRecorder()
		if err := SetAuthCookiesWithOptions(rec, "test-token", ttl, true); err != nil {
			t.Fatalf("SetAuthCookiesWithOptions: %v", err)
		}
		after := time.Now()

		cookies := rec.Result().Cookies()
		if len(cookies) != 2 {
			t.Fatalf("expected 2 cookies, got %d", len(cookies))
		}
		var csrfToken string
		for _, c := range cookies {
			if c.Path != "/" {
				t.Errorf("cookie %q Path = %q, want /", c.Name, c.Path)
			}
			if c.Domain != "app.example.com" {
				t.Errorf("cookie %q Domain = %q, want app.example.com", c.Name, c.Domain)
			}
			if !c.Secure {
				t.Errorf("cookie %q missing Secure flag", c.Name)
			}
			if c.SameSite != http.SameSiteStrictMode {
				t.Errorf("cookie %q SameSite = %v, want Strict", c.Name, c.SameSite)
			}
			if c.MaxAge != int(ttl.Seconds()) {
				t.Errorf("cookie %q MaxAge = %d, want %d", c.Name, c.MaxAge, int(ttl.Seconds()))
			}
			if c.Expires.IsZero() {
				t.Errorf("cookie %q missing Expires", c.Name)
			} else if c.Expires.Before(before.Add(ttl).Add(-2*time.Second)) || c.Expires.After(after.Add(ttl).Add(2*time.Second)) {
				t.Errorf("cookie %q Expires = %v, outside expected window around +%v", c.Name, c.Expires, ttl)
			}
			switch c.Name {
			case AuthCookieName:
				if !c.HttpOnly {
					t.Errorf("auth cookie must be HttpOnly")
				}
			case CSRFCookieName:
				if c.HttpOnly {
					t.Errorf("csrf cookie must not be HttpOnly")
				}
				csrfToken = c.Value
			default:
				t.Errorf("unexpected cookie %q", c.Name)
			}
		}

		req := httptest.NewRequest(http.MethodPost, "/api/test", nil)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		req.Header.Set("X-CSRF-Token", csrfToken)
		if !ValidateCSRF(req) {
			t.Fatal("ValidateCSRF failed for persistent cookies")
		}
	})

	t.Run("session", func(t *testing.T) {
		rec := httptest.NewRecorder()
		if err := SetAuthCookiesWithOptions(rec, "test-token", 24*time.Hour, false); err != nil {
			t.Fatalf("SetAuthCookiesWithOptions: %v", err)
		}

		for _, raw := range rec.Header().Values("Set-Cookie") {
			lower := strings.ToLower(raw)
			if strings.Contains(lower, "max-age=") {
				t.Errorf("session cookie unexpectedly contains Max-Age: %q", raw)
			}
			if strings.Contains(lower, "expires=") {
				t.Errorf("session cookie unexpectedly contains Expires: %q", raw)
			}
		}

		cookies := rec.Result().Cookies()
		if len(cookies) != 2 {
			t.Fatalf("expected 2 cookies, got %d", len(cookies))
		}
		var csrfToken string
		for _, c := range cookies {
			if c.Path != "/" {
				t.Errorf("cookie %q Path = %q, want /", c.Name, c.Path)
			}
			if c.Domain != "app.example.com" {
				t.Errorf("cookie %q Domain = %q, want app.example.com", c.Name, c.Domain)
			}
			if !c.Secure {
				t.Errorf("cookie %q missing Secure flag", c.Name)
			}
			if c.SameSite != http.SameSiteStrictMode {
				t.Errorf("cookie %q SameSite = %v, want Strict", c.Name, c.SameSite)
			}
			if c.MaxAge != 0 {
				t.Errorf("session cookie %q MaxAge = %d, want 0", c.Name, c.MaxAge)
			}
			if !c.Expires.IsZero() {
				t.Errorf("session cookie %q Expires = %v, want zero", c.Name, c.Expires)
			}
			switch c.Name {
			case AuthCookieName:
				if !c.HttpOnly {
					t.Errorf("auth cookie must be HttpOnly")
				}
			case CSRFCookieName:
				if c.HttpOnly {
					t.Errorf("csrf cookie must not be HttpOnly")
				}
				csrfToken = c.Value
			default:
				t.Errorf("unexpected cookie %q", c.Name)
			}
		}

		req := httptest.NewRequest(http.MethodPost, "/api/test", nil)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		req.Header.Set("X-CSRF-Token", csrfToken)
		if !ValidateCSRF(req) {
			t.Fatal("ValidateCSRF failed for session cookies")
		}
	})
}
