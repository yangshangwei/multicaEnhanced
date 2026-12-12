package main

import (
	"bytes"
	"log"
	"log/slog"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
)

func TestLogFeatureDeliveryGateConfig(t *testing.T) {
	var out bytes.Buffer
	previous := slog.Default()
	writer, flags := log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(&out, nil)))
	t.Cleanup(func() {
		slog.SetDefault(previous)
		log.SetOutput(writer)
		log.SetFlags(flags)
	})
	for _, tc := range []struct {
		name string
		gate service.FeatureDeliveryGateSettings
		want []string
	}{
		{"unset", service.FeatureDeliveryGateSettings{}, nil},
		{"enabled", service.FeatureDeliveryGateSettings{Project: "p", Enabled: true}, []string{"level=INFO", "feature delivery gate enabled", "project_id=p"}},
		{"noncanonical", service.FeatureDeliveryGateSettings{Project: "P ", Problems: []string{"gate_project_noncanonical"}}, []string{"level=WARN", "gate stays off", "MULTICA_FEATURE_DELIVERY_GATE_PROJECT", `value="P "`}},
		{"incomplete", service.FeatureDeliveryGateSettings{Project: "p", Enabled: true, Problems: []string{"github_repository_missing", "required_checks_missing"}},
			[]string{"feature delivery gate enabled", "MULTICA_FEATURE_DELIVERY_GITHUB_REPOSITORY", "MULTICA_FEATURE_DELIVERY_REQUIRED_CHECKS", "checks_unverified"}},
	} {
		out.Reset()
		logFeatureDeliveryGateConfig(tc.gate)
		if tc.want == nil && out.Len() != 0 {
			t.Errorf("%s: logged %q", tc.name, out.String())
		}
		for _, part := range tc.want {
			if !strings.Contains(out.String(), part) {
				t.Errorf("%s: log %q lacks %q", tc.name, out.String(), part)
			}
		}
	}
}
