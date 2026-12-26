package daemonws

import "testing"

func TestClientIdentity_AllowsWorkspace_FailsClosedOnEmpty(t *testing.T) {
	cases := []struct {
		name      string
		identity  ClientIdentity
		workspace string
		want      bool
	}{
		{
			name:      "empty identity fails closed",
			identity:  ClientIdentity{UserID: "user-1"},
			workspace: "ws-1",
			want:      false,
		},
		{
			name:      "empty target workspace fails closed",
			identity:  ClientIdentity{WorkspaceID: "ws-1"},
			workspace: "",
			want:      false,
		},
		{
			name:      "matching WorkspaceID allowed",
			identity:  ClientIdentity{WorkspaceID: "ws-1"},
			workspace: "ws-1",
			want:      true,
		},
		{
			name:      "mismatched WorkspaceID denied",
			identity:  ClientIdentity{WorkspaceID: "ws-1"},
			workspace: "ws-2",
			want:      false,
		},
		{
			name:      "matching WorkspaceIDs allowed",
			identity:  ClientIdentity{WorkspaceIDs: []string{"ws-1", "ws-2"}},
			workspace: "ws-2",
			want:      true,
		},
		{
			name:      "non-matching WorkspaceIDs denied",
			identity:  ClientIdentity{WorkspaceIDs: []string{"ws-1", "ws-2"}},
			workspace: "ws-3",
			want:      false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.identity.AllowsWorkspace(tc.workspace); got != tc.want {
				t.Fatalf("AllowsWorkspace(%q) = %v, want %v", tc.workspace, got, tc.want)
			}
		})
	}
}
