package main

import (
	"net/http"
	"testing"
)

func TestPlatformAdminRouterDelegatedWrites(t *testing.T) {
	f := newPlatformAdminRouterFixture(t)
	for _, tc := range []struct {
		role                              string
		alert, control, account, resource bool
	}{
		{"ops_admin", true, true, false, false},
		{"on_call", true, false, false, false},
		{"resource_admin", false, false, false, true},
		{"user_admin", false, false, true, false},
		{"auditor", false, false, false, false},
		{"platform_observer", false, false, false, false},
	} {
		actor := f.user(t, tc.role)
		t.Run(tc.role, func(t *testing.T) {
			token := platformRouterJWT(t, actor, nil)
			me := f.request(t, token, false, http.MethodGet, "/api/admin/me", nil, nil).Want(200).Map()
			if me["role"] != tc.role {
				t.Fatal("incorrect role")
			}
			// An invalid UUID gives a deterministic 400 only after authorization.
			for path, allowed := range map[string]bool{
				"/api/admin/alerts/invalid/acknowledge":      tc.alert,
				"/api/admin/alert-thresholds":                tc.control,
				"/api/admin/alert-silences":                  tc.control,
				"/api/admin/tasks/invalid/cancel":            tc.control,
				"/api/admin/installations/invalid/admission": tc.control,
				"/api/admin/users/invalid/disable":           tc.account,
				"/api/admin/users/invalid/restore":           tc.account,
				"/api/admin/users/invalid/recover-password":  tc.account,
				"/api/admin/users/invalid/role":              false,
				"/api/admin/collaboration/gate":              false,
			} {
				status := 403
				if allowed {
					status = 400
				}
				f.request(t, token, false, http.MethodPost, path, nil, nil).Want(status)
			}
			if !tc.resource {
				f.request(t, token, false, http.MethodPost, "/api/admin/resources/skill/preview", nil, nil).Want(403)
			}
			f.request(t, token, false, http.MethodGet, "/api/admin/users?role="+tc.role, nil, nil).Want(200)
		})
	}
	list := f.request(t, platformRouterJWT(t, f.user(t, "super_admin"), nil), false, http.MethodGet, "/api/admin/users?role=responders&status=active", nil, nil).Want(200).Map()
	if len(list["items"].([]any)) != 3 {
		t.Fatalf("incorrect responder count %d", len(list["items"].([]any)))
	}
}

func TestPlatformAdminRouterAgentDirectoryRead(t *testing.T) {
	f := newPlatformAdminRouterFixture(t)
	for _, role := range []string{"super_admin", "ops_admin", "on_call", "user_admin", "resource_admin", "auditor", "platform_observer", ""} {
		token := platformRouterJWT(t, f.user(t, role), nil)
		list, invalidDetail := 200, 400
		if role == "" {
			list, invalidDetail = 403, 403
		}
		platformAssertNoStore(t, f.request(t, token, false, http.MethodGet, "/api/admin/agents", nil, nil).Want(list))
		platformAssertNoStore(t, f.request(t, token, false, http.MethodGet, "/api/admin/agents/invalid", nil, nil).Want(invalidDetail))
	}
}
