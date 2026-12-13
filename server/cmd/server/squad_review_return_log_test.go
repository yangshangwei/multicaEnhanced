package main

import (
	"bytes"
	"context"
	"log"
	"log/slog"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

func TestLogSquadReviewReturnConfig(t *testing.T) {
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
		name, raw string
		want      []string
		absent    []string
	}{
		{"unset", "", nil, nil},
		{"false", "false", nil, nil},
		{"boolean", "true", []string{"level=WARN", "ignored=on"}, []string{"INFO"}},
		{"enabled", "review-gate", []string{"level=INFO", "restricted reviewer return enabled", "squads=review-gate"}, []string{"WARN"}},
		{"typo and unflagged", "review-gate,reviewgate,feature-delivery,true", []string{"squads=review-gate", "level=WARN", "FF_SQUAD_REVIEW_RETURN_SQUADS", "ignored=reviewgate,feature-delivery,true"}, nil},
		{"duplicate", "review-gate,docs,review-gate", []string{"squads=review-gate,docs\n", "level=WARN", `ignored="review-gate (duplicate)"`}, nil},
		{"full-width comma", "review-gate，docs", []string{"level=WARN", "ignored=review-gate，docs"}, []string{"INFO"}},
		{"malformed percentage", "review-gate%", []string{"level=WARN", `ignored="malformed percentage"`}, []string{"INFO"}},
	} {
		out.Reset()
		t.Setenv("FF_SQUAD_REVIEW_RETURN_SQUADS", tc.raw)
		logSquadReviewReturnConfig(service.SquadReviewReturnConfig(context.Background(), featureflag.NewService(featureflag.NewEnvProvider("FF_"))))
		if tc.want == nil && out.Len() != 0 {
			t.Errorf("%s: logged %q", tc.name, out.String())
		}
		for _, part := range tc.want {
			if !strings.Contains(out.String(), part) {
				t.Errorf("%s: log %q lacks %q", tc.name, out.String(), part)
			}
		}
		for _, part := range tc.absent {
			if strings.Contains(out.String(), part) {
				t.Errorf("%s: log %q has %q", tc.name, out.String(), part)
			}
		}
	}
}
