package handler

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestAssistJSONFieldStreamDraftSplitUTF8AndEscapes(t *testing.T) {
	payload := `{"reasoning":"hidden chain","title":"支持微信\n登录 😀","description":"保留手机号\u4e2d\u6587描述","criteria":[{"text":"支持微信登录","source":"微信登录"},{"text":"链接 7 天失效","source":"7 天后失效"}]}`
	s := newDraftJSONStream()
	var title, desc strings.Builder
	var objects []json.RawMessage

	// Feed byte-by-byte to stress UTF-8 multi-byte boundaries, escapes, and object framing.
	for i := 0; i < len(payload); i++ {
		res, err := s.Push(payload[i : i+1])
		if err != nil {
			t.Fatalf("Push failed at byte %d: %v", i, err)
		}
		for _, d := range res.Deltas {
			switch d.Field {
			case "title":
				title.WriteString(d.Text)
			case "description":
				desc.WriteString(d.Text)
			default:
				t.Fatalf("unexpected field delta: %q", d.Field)
			}
		}
		objects = append(objects, res.Objects...)
	}

	if title.String() != "支持微信\n登录 😀" {
		t.Fatalf("title = %q, want %q", title.String(), "支持微信\n登录 😀")
	}
	if desc.String() != "保留手机号中文描述" {
		t.Fatalf("description = %q, want %q", desc.String(), "保留手机号中文描述")
	}
	if len(objects) != 2 {
		t.Fatalf("got %d criteria objects, want 2", len(objects))
	}
	var first struct {
		Text   string `json:"text"`
		Source string `json:"source"`
	}
	if err := json.Unmarshal(objects[0], &first); err != nil {
		t.Fatalf("unmarshal criterion 0: %v", err)
	}
	if first.Text != "支持微信登录" || first.Source != "微信登录" {
		t.Fatalf("unexpected criterion 0: %+v", first)
	}
}

func TestAssistJSONFieldStreamDraftReorderedKeys(t *testing.T) {
	payload := `{"criteria":[{"text":"A","source":"A"}],"description":"Desc body","title":"Title line"}`
	s := newDraftJSONStream()
	res, err := s.Push(payload)
	if err != nil {
		t.Fatalf("Push failed: %v", err)
	}
	if len(res.Objects) != 1 {
		t.Fatalf("objects = %d, want 1", len(res.Objects))
	}
	var gotTitle, gotDesc string
	for _, d := range res.Deltas {
		if d.Field == "title" {
			gotTitle += d.Text
		}
		if d.Field == "description" {
			gotDesc += d.Text
		}
	}
	if gotTitle != "Title line" || gotDesc != "Desc body" {
		t.Fatalf("got title=%q desc=%q", gotTitle, gotDesc)
	}
}

func TestAssistJSONFieldStreamRecommendItems(t *testing.T) {
	payload := `{"recommendations":[{"ref":"c1","evidence":"Handles billing {and} refunds."},{"ref":"c2","evidence":"Frontend UI"}]}`
	s := newRecommendJSONStream()
	var items []json.RawMessage
	for i := 0; i < len(payload); i += 5 {
		end := min(i+5, len(payload))
		res, err := s.Push(payload[i:end])
		if err != nil {
			t.Fatalf("Push failed: %v", err)
		}
		items = append(items, res.Objects...)
	}
	if len(items) != 2 {
		t.Fatalf("got %d items, want 2", len(items))
	}
	var first struct {
		Ref      string `json:"ref"`
		Evidence string `json:"evidence"`
	}
	if err := json.Unmarshal(items[0], &first); err != nil {
		t.Fatalf("unmarshal item 0: %v", err)
	}
	if first.Ref != "c1" || first.Evidence != "Handles billing {and} refunds." {
		t.Fatalf("unexpected item 0: %+v", first)
	}
}

func TestAssistJSONFieldStreamRejectsLimitsAndDuplicates(t *testing.T) {
	s := newDraftJSONStream()
	if _, err := s.Push(`{"title":"a","title":"b"}`); err == nil {
		t.Fatal("expected error on duplicate title key")
	}
	s2 := newRecommendJSONStream()
	if _, err := s2.Push(`{"recommendations":[{"ref":"c1","evidence":"a"},{"ref":"c2","evidence":"b"},{"ref":"c3","evidence":"c"},{"ref":"c4","evidence":"d"}]}`); err == nil {
		t.Fatal("expected error when recommendation count exceeds 3")
	}
}
