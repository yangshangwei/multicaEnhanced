package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/llm"
)

const draftEndpoint = "/api/issues/prepare-draft"

func TestPrepareIssueDraftReadOnly(t *testing.T) {
	const issues = "SELECT count(*) FROM issue WHERE workspace_id=$1"
	const tasks = "SELECT count(*) FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id WHERE a.workspace_id=$1"
	beforeIssues := dbfx.Count(t, issues, testWorkspaceID)
	beforeTasks := dbfx.Count(t, tasks, testWorkspaceID)
	for _, mode := range []string{"manual", "agent"} {
		t.Run(mode, func(t *testing.T) {
			const source = "邀请链接 7 天后失效。\n\n!file[brief.pdf](/uploads/brief.pdf)"
			h, calls := descriptionAssistHandler(t, http.StatusOK, `{"title":"邀请成员","description":"生成邀请链接。\n\n!file[brief.pdf](/uploads/brief.pdf)","criteria":[{"text":"邀请链接有效期为 7 天","source":"7 天后失效"}]}`)
			req := newRequest(http.MethodPost, draftEndpoint, map[string]any{"text": source, "title": "邀请", "mode": mode})
			var result prepareIssueDraftResponse
			testutil.Call(t, h.PrepareIssueDraft, req).Want(http.StatusOK).JSON(&result)
			if calls.Load() != 1 || result.Title != "邀请成员" || !strings.Contains(result.Description, "!file[brief.pdf]") || len(result.Criteria) != 1 || result.Criteria[0].Source != "7 天后失效" {
				t.Fatalf("unexpected draft: %+v", result)
			}
		})
	}
	if dbfx.Count(t, issues, testWorkspaceID) != beforeIssues || dbfx.Count(t, tasks, testWorkspaceID) != beforeTasks {
		t.Fatal("preparing a draft must not create an issue or queue work")
	}
}

func TestPrepareIssueDraftLimitsAndAccess(t *testing.T) {
	h, calls := descriptionAssistHandler(t, http.StatusOK, `{"title":"Task","description":"Text","criteria":[]}`)
	for _, body := range []any{
		map[string]any{"mode": "manual", "text": " "},
		map[string]any{"mode": "agent", "text": strings.Repeat("中", 20001)},
		map[string]any{"mode": "manual", "text": "x", "title": strings.Repeat("x", 501)},
		map[string]any{"mode": "manual", "text": "x", "attachment_ids": []string{"not-an-input"}},
		map[string]any{"mode": "unknown", "text": "x"},
	} {
		testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, body)).Want(http.StatusBadRequest)
	}
	for _, body := range []string{
		`{"text":"x","mode":"manual"} {}`,
		strings.Repeat(" ", descriptionAssistBodyLimit) + `{"text":"x","mode":"manual"}`,
	} {
		req := testutil.WithHeaders(testutil.JSONRequest(http.MethodPost, draftEndpoint, body), "X-User-ID", testUserID, "X-Workspace-ID", testWorkspaceID)
		testutil.Call(t, h.PrepareIssueDraft, req).Want(http.StatusBadRequest)
	}
	for _, tc := range []struct {
		user, ws string
		status   int
	}{
		{"", testWorkspaceID, http.StatusUnauthorized},
		{testUserID, "00000000-0000-0000-0000-000000000001", http.StatusNotFound},
	} {
		req := newRequest(http.MethodPost, draftEndpoint, map[string]any{"text": "Text", "mode": "agent"})
		req.Header.Set("X-User-ID", tc.user)
		req.Header.Set("X-Workspace-ID", tc.ws)
		testutil.Call(t, h.PrepareIssueDraft, req).Want(tc.status)
	}
	if calls.Load() != 0 {
		t.Fatal("invalid input reached model")
	}
	var result prepareIssueDraftResponse
	testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, map[string]any{"text": strings.Repeat("😀", 20000), "title": strings.Repeat("😀", 500), "mode": "manual"})).Want(http.StatusOK).JSON(&result)
	if result.Criteria == nil || len(result.Criteria) != 0 {
		t.Fatal("do not invent criteria")
	}
}

func TestPrepareIssueDraftRejectsInvalidOutput(t *testing.T) {
	for _, tc := range []struct{ name, input, raw string }{
		{"invalid json", "Text", "not json"},
		{"missing criteria", "Text", `{"title":"Task","description":"Text"}`},
		{"null criteria", "Text", `{"title":"Task","description":"Text","criteria":null}`},
		{"blank description", "Text", `{"title":"Task","description":" ","criteria":[]}`},
		{"multiline title", "Text", `{"title":"Task\nnew","description":"Text","criteria":[]}`},
		{"extra field", "Text", `{"title":"Task","description":"Text","criteria":[],"assignee":"someone"}`},
		{"trailing json", "Text", `{"title":"Task","description":"Text","criteria":[]} {}`},
		{"invented evidence", "Text", `{"title":"Task","description":"Text","criteria":[{"text":"a","source":"missing"}]}`},
		{"blank evidence", "A B", `{"title":"Task","description":"Text","criteria":[{"text":"a","source":" "}]}`},
		{"multiline criterion", "Text", `{"title":"Task","description":"Text","criteria":[{"text":"a\nb","source":"Text"}]}`},
		{"lost mention", "[A](mention:agent:123)", `{"title":"Task","description":"Text","criteria":[]}`},
		{"lost file", "!file[brief.pdf](/uploads/brief.pdf)", `{"title":"Task","description":"[brief.pdf](/uploads/brief.pdf)","criteria":[]}`},
		{"invented link", "Text", `{"title":"Task","description":"[b](https://example.com)","criteria":[]}`},
		{"added title URL", "Text", `{"title":"https://example.com","description":"Text","criteria":[]}`},
		{"criterion link", "Text", `{"title":"Task","description":"Text","criteria":[{"text":"[a](https://example.com)","source":"Text"}]}`},
		{"lost code", "`raw`", `{"title":"Task","description":"Text","criteria":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, _ := descriptionAssistHandler(t, http.StatusOK, tc.raw)
			got := testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, map[string]any{"mode": "agent", "text": tc.input})).Want(http.StatusBadGateway).Map()
			if got["code"] != "ai_invalid_output" {
				t.Fatalf("unexpected response %+v", got)
			}
		})
	}
}

func TestPrepareIssueDraftOutputBounds(t *testing.T) {
	for _, tc := range []struct {
		title, description, criteria, text, source int
		valid                                      bool
	}{
		{500, 30000, 1, 500, 500, true},
		{501, 1, 1, 1, 1, false},
		{1, 30001, 1, 1, 1, false},
		{1, 1, 13, 1, 1, false},
		{1, 1, 1, 501, 1, false},
		{1, 1, 1, 1, 501, false},
	} {
		items := make([]map[string]string, tc.criteria)
		for i := range items {
			items[i] = map[string]string{"text": strings.Repeat("😀", tc.text), "source": strings.Repeat("字", tc.source)}
		}
		b, err := json.Marshal(map[string]any{"title": strings.Repeat("😀", tc.title), "description": strings.Repeat("字", tc.description), "criteria": items})
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := parseIssueDraftResponse(strings.Repeat("字", 501), string(b)); ok != tc.valid {
			t.Errorf("unexpected validity %t for %+v", ok, tc)
		}
	}
}

func TestPrepareIssueDraftFailures(t *testing.T) {
	body := map[string]any{"text": "Text", "mode": "agent"}
	h, calls := descriptionAssistHandler(t, http.StatusBadGateway, "private upstream details")
	res := testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, body)).Want(http.StatusBadGateway).Map()
	message, ok := res["error"].(string)
	if !ok || res["code"] != "ai_generation_failed" || strings.Contains(message, "private upstream details") {
		t.Fatalf("unexpected failure: %v", res)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, body).WithContext(ctx))
	if calls.Load() != 1 {
		t.Fatal("canceled request reached provider")
	}
	h.LLM = nil
	testutil.Call(t, h.PrepareIssueDraft, newRequest(http.MethodPost, draftEndpoint, body)).Want(http.StatusServiceUnavailable)
}

func TestPrepareIssueDraftDeadline(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer srv.Close()
	defer close(release)
	h := &Handler{Queries: testHandler.Queries, LLM: llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL})}
	ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
	defer cancel()
	req := newRequest(http.MethodPost, draftEndpoint, map[string]any{"text": "Text", "mode": "manual"})
	got := testutil.Call(t, h.PrepareIssueDraft, req.WithContext(ctx)).Want(http.StatusGatewayTimeout).Map()
	if got["code"] != "ai_timeout" || len(descriptionAssistSlots) != 0 {
		t.Fatalf("unexpected timeout or leaked slot: %+v", got)
	}
}

func TestPrepareIssueDraftRejectsNonHumanActors(t *testing.T) {
	h, calls := descriptionAssistHandler(t, http.StatusOK, `{"title":"Task","description":"Text","criteria":[]}`)
	for _, tc := range []struct{ header, value string }{
		{"X-Agent-ID", "agent-123"},
		{"X-Actor-Source", "task_token"},
	} {
		req := newRequest(http.MethodPost, draftEndpoint, map[string]any{"mode": "agent", "text": "Text"})
		req.Header.Set(tc.header, tc.value)
		testutil.Call(t, h.PrepareIssueDraft, req).Want(http.StatusForbidden)
	}
	if calls.Load() != 0 {
		t.Fatal("non-human actor reached provider")
	}
}

func TestPrepareIssueDraftStreamsEventsAndValidatesDone(t *testing.T) {
	const source = "邀请链接 7 天后失效。\n\n!file[brief.pdf](/uploads/brief.pdf)"
	chunks := []string{
		`{"title":"邀请`,
		`成员","description":"生成邀请链接。\n\n!file[brief.pdf](/uploads/brief.pdf)",`,
		`"criteria":[{"text":"邀请链接有效期为 7 天","source":"7 天后失效"}]}`,
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request map[string]any
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if request["stream"] != true {
			t.Fatalf("expected streaming upstream request, got %v", request["stream"])
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		for _, chunk := range chunks {
			raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"content": chunk}}}})
			_, _ = io.WriteString(w, "data: "+string(raw)+"\n\n")
			if flusher != nil {
				flusher.Flush()
			}
		}
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	retries, _ := llm.Retries(0)
	h := &Handler{Queries: testHandler.Queries, LLM: llm.New(llm.Config{APIKey: "test", BaseURL: srv.URL, DefaultModel: "assist-test-model", MaxRetries: retries})}
	req := newRequest(http.MethodPost, draftEndpoint, map[string]any{"text": source, "title": "邀请", "mode": "agent"})
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()
	h.PrepareIssueDraft(rec, req)
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected stream response: %d %q %s", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
	body := rec.Body.String()
	for _, want := range []string{
		"event: start\n",
		"event: title_delta\ndata: {\"text\":\"邀请\"}\n\n",
		"event: title_delta\ndata: {\"text\":\"成员\"}\n\n",
		"event: text_delta\n",
		"event: criterion\ndata: {\"index\":0,\"source\":\"7 天后失效\",\"text\":\"邀请链接有效期为 7 天\"}\n\n",
		"event: done\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("missing %q in SSE body:\n%s", want, body)
		}
	}
	if strings.Contains(body, "event: error") {
		t.Fatalf("unexpected error event: %s", body)
	}
}
