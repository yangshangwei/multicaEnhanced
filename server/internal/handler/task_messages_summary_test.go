package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestTruncateUTF8Bytes(t *testing.T) {
	t.Parallel()

	if got := truncateUTF8Bytes("hello", 10); got != "hello" {
		t.Fatalf("short string changed: got %q", got)
	}

	// Each Chinese character is 3 UTF-8 bytes; cutting at 10 bytes must back up to 9.
	zh := strings.Repeat("中文测", 10)
	got := truncateUTF8Bytes(zh, 10)
	if len(got) > 10 {
		t.Fatalf("exceeded byte cap: len=%d", len(got))
	}
	if !utf8.ValidString(got) {
		t.Fatalf("truncated string is invalid UTF-8: %x", got)
	}
	if got != "中文测" {
		t.Fatalf("unexpected cut: got %q, want %q", got, "中文测")
	}
}

func TestListTaskMessagesSummaryAndGetBySeq(t *testing.T) {
	if testPool == nil || testHandler == nil {
		t.Skip("database test environment not initialized")
	}

	runtimeID := dbfx.Runtime(t, "Summary msg runtime", testutil.Cols{
		"runtime_mode": "local",
		"provider":     "codex",
	})
	agentID := dbfx.Agent(t, "Summary msg coder", runtimeID, testutil.Cols{"runtime_mode": "local"})
	issueID := dbfx.Issue(t, "Summary msg issue", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agentID,
	})
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"runtime_id": runtimeID,
		"issue_id":   issueID,
		"status":     "completed",
	})
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM task_message WHERE task_id = $1`, taskID)
	})

	largeOutput := strings.Repeat("line-of-command-output-0123456789\n", 150) // ~5100 bytes
	dbfx.Insert(t, "task_message", testutil.Cols{
		"task_id": taskID,
		"seq":     1,
		"type":    "tool_use",
		"tool":    "Bash",
		"input":   `{"command":"go test ./..."}`,
	})
	dbfx.Insert(t, "task_message", testutil.Cols{
		"task_id": taskID,
		"seq":     2,
		"type":    "tool_result",
		"tool":    "Bash",
		"output":  largeOutput,
	})

	// 1. Summary mode truncates large output and sets output_truncated + output_byte_length.
	var summaryMsgs []protocol.TaskMessagePayload
	summaryReq := forkRequest(
		http.MethodGet,
		"/api/tasks/"+taskID+"/messages?mode=summary",
		testUserID,
		nil,
		"taskId", taskID,
	)
	testutil.Call(t, testHandler.ListTaskMessagesByUser, summaryReq).Want(http.StatusOK).JSON(&summaryMsgs)
	if len(summaryMsgs) != 2 {
		t.Fatalf("expected 2 messages, got %d", len(summaryMsgs))
	}
	resMsg := summaryMsgs[1]
	if !resMsg.OutputTruncated {
		t.Fatalf("expected OutputTruncated=true in summary mode")
	}
	if resMsg.OutputByteLength != len(largeOutput) {
		t.Fatalf("OutputByteLength = %d, want %d", resMsg.OutputByteLength, len(largeOutput))
	}
	if len(resMsg.Output) > maxSummaryTaskMessageOutputBytes {
		t.Fatalf("truncated output len=%d exceeded cap %d", len(resMsg.Output), maxSummaryTaskMessageOutputBytes)
	}

	// 2. Default mode (backward compatible) returns full untruncated output.
	var fullMsgs []protocol.TaskMessagePayload
	fullReq := forkRequest(
		http.MethodGet,
		"/api/tasks/"+taskID+"/messages",
		testUserID,
		nil,
		"taskId", taskID,
	)
	testutil.Call(t, testHandler.ListTaskMessagesByUser, fullReq).Want(http.StatusOK).JSON(&fullMsgs)
	if len(fullMsgs) != 2 || fullMsgs[1].Output != largeOutput || fullMsgs[1].OutputTruncated {
		t.Fatalf("default list mode must preserve full output unmodified")
	}

	// 3. On-demand hydration endpoint returns full untruncated payload for seq=2.
	var single protocol.TaskMessagePayload
	singleReq := forkRequest(
		http.MethodGet,
		"/api/tasks/"+taskID+"/messages/2",
		testUserID,
		nil,
		"taskId", taskID, "seq", "2",
	)
	testutil.Call(t, testHandler.GetTaskMessageBySeqByUser, singleReq).Want(http.StatusOK).JSON(&single)
	if single.Seq != 2 || single.Output != largeOutput || single.OutputTruncated {
		t.Fatalf("GetTaskMessageBySeqByUser returned unexpected payload: seq=%d len=%d truncated=%v",
			single.Seq, len(single.Output), single.OutputTruncated)
	}
}
