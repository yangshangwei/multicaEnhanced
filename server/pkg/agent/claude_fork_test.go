package agent

import (
	"slices"
	"testing"
)

func TestBuildClaudeArgs_ForkSessionFlag(t *testing.T) {
	forkArgs := buildClaudeArgs(ExecOptions{
		ResumeSessionID: "ses-source-123",
		ForkSession:     true,
	}, nil)
	if !slices.Contains(forkArgs, "--resume") || !slices.Contains(forkArgs, "ses-source-123") || !slices.Contains(forkArgs, "--fork-session") {
		t.Fatalf("expected --resume ses-source-123 --fork-session, got %v", forkArgs)
	}

	resumeOnlyArgs := buildClaudeArgs(ExecOptions{
		ResumeSessionID: "ses-source-123",
		ForkSession:     false,
	}, nil)
	if slices.Contains(resumeOnlyArgs, "--fork-session") {
		t.Fatalf("did not expect --fork-session when ForkSession=false, got %v", resumeOnlyArgs)
	}
}
