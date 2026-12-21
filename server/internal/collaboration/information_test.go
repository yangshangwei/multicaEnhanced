package collaboration

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestInformationTextValid(t *testing.T) {
	if !InformationTextValid("Provide the callback ID.") {
		t.Fatal("rejected valid information text")
	}
	if !InformationTextValid(strings.Repeat("a", InformationTextLimit)) {
		t.Fatal("rejected exact limit information text")
	}
	for name, value := range map[string]string{
		"empty":        "",
		"whitespace":   " \t\n ",
		"nul rune":     "hello\x00world",
		"invalid utf8": "hello" + string([]byte{0xff}),
		"too large":    strings.Repeat("a", InformationTextLimit+1),
	} {
		t.Run(name, func(t *testing.T) {
			if InformationTextValid(value) {
				t.Fatalf("accepted invalid text %q", name)
			}
		})
	}
}

func TestParseInformationEstimate(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
	}{
		{"2026-12-21T10:15:30Z", "2026-12-21T10:15:30.000000Z"},
		{"2026-12-21T10:15:30.123456Z", "2026-12-21T10:15:30.123456Z"},
		{"2026-12-21T18:15:30.5+08:00", "2026-12-21T10:15:30.500000Z"},
		{"0001-01-01T00:00:00Z", "0001-01-01T00:00:00.000000Z"},
		{"9999-12-31T23:59:59.999999Z", "9999-12-31T23:59:59.999999Z"},
	} {
		t.Run("valid/"+tc.raw, func(t *testing.T) {
			got, ok := ParseInformationEstimate(tc.raw)
			if !ok || got.Location() != time.UTC || FormatInformationTime(got) != tc.want {
				t.Fatalf("ParseInformationEstimate(%q)=(%v,%v), want %s", tc.raw, got, ok, tc.want)
			}
		})
	}

	for _, raw := range []string{
		"",
		"2026-12-21",
		"2026-12-21T10:15:30",
		"2026-12-21T10:15:30.1234567Z",
		"2026-12-21T10:15:30+24:00",
		"2026-12-21T10:15:30+08:60",
		"0000-12-31T23:59:59Z",
		"0001-01-01T00:00:00+01:00",
		"9999-12-31T23:59:59-01:00",
		"2026-02-29T10:00:00Z",
	} {
		t.Run("invalid/"+raw, func(t *testing.T) {
			if _, ok := ParseInformationEstimate(raw); ok {
				t.Fatalf("accepted invalid estimate %q", raw)
			}
		})
	}
}

func TestValidateInformationMetadata(t *testing.T) {
	cond := "Confirm production invoice ID"
	est := "2026-12-22T09:30:00Z"
	badEst := "not-a-time"
	blank := "   "

	val, code := ValidateInformationMetadata("Need invoice ID", &cond, &est, true)
	if code != "" || val == nil || val.Condition != cond || FormatInformationTime(val.Estimate) != "2026-12-22T09:30:00.000000Z" {
		t.Fatalf("valid managed got (%+v, %q)", val, code)
	}
	if val, code := ValidateInformationMetadata("Legacy note", nil, nil, false); code != "" || val != nil {
		t.Fatalf("legacy unmanaged got (%+v, %q), want (nil, \"\")", val, code)
	}
	if val, code := ValidateInformationMetadata("Managed note", nil, nil, true); code != "information_metadata_required" || val != nil {
		t.Fatalf("managed missing got (%+v, %q)", val, code)
	}
	for name, fn := range map[string]func() (*InformationBlockValue, string){
		"condition only": func() (*InformationBlockValue, string) { return ValidateInformationMetadata("note", &cond, nil, false) },
		"estimate only":  func() (*InformationBlockValue, string) { return ValidateInformationMetadata("note", nil, &est, false) },
		"blank note":     func() (*InformationBlockValue, string) { return ValidateInformationMetadata("   ", &cond, &est, true) },
		"blank cond": func() (*InformationBlockValue, string) {
			return ValidateInformationMetadata("note", &blank, &est, true)
		},
		"bad estimate": func() (*InformationBlockValue, string) {
			return ValidateInformationMetadata("note", &cond, &badEst, true)
		},
	} {
		t.Run(name, func(t *testing.T) {
			if val, code := fn(); val != nil || code != "information_metadata_invalid" {
				t.Fatalf("got (%+v, %q), want (nil, information_metadata_invalid)", val, code)
			}
		})
	}
}

func TestEvaluateInformationBlock(t *testing.T) {
	legacy := EvaluateInformationBlock(InformationRowFacts{Note: "legacy"})
	if legacy.ProtocolVersion != 1 || legacy.State != "legacy" || legacy.UnblockCondition != nil || legacy.EstimatedResolutionAt != nil || legacy.ReasonCode != nil {
		t.Fatalf("unexpected legacy block: %+v", legacy)
	}
	raw, err := json.Marshal(legacy)
	if err != nil || string(raw) != `{"protocol_version":1,"state":"legacy"}` {
		t.Fatalf("legacy JSON=%s err=%v", raw, err)
	}

	instant := time.Date(2026, 12, 22, 9, 30, 0, 123000, time.UTC)
	complete := EvaluateInformationBlock(InformationRowFacts{
		Note:                     "Need invoice ID",
		HasUnblockCondition:      true,
		UnblockCondition:         "Confirm production invoice ID",
		HasEstimatedResolutionAt: true,
		EstimatedResolutionAt:    instant,
		EstimateFinite:           true,
		HasValidRecipient:        true,
	})
	if complete.State != "complete" || complete.UnblockCondition == nil || *complete.UnblockCondition != "Confirm production invoice ID" ||
		complete.EstimatedResolutionAt == nil || *complete.EstimatedResolutionAt != "2026-12-22T09:30:00.000123Z" || complete.ReasonCode != nil {
		t.Fatalf("unexpected complete block: %+v", complete)
	}

	for name, facts := range map[string]InformationRowFacts{
		"partial condition": {Note: "ok", HasUnblockCondition: true, UnblockCondition: "cond", HasValidRecipient: true},
		"partial estimate":  {Note: "ok", HasEstimatedResolutionAt: true, EstimatedResolutionAt: instant, EstimateFinite: true, HasValidRecipient: true},
		"missing recipient": {Note: "ok", HasUnblockCondition: true, UnblockCondition: "cond", HasEstimatedResolutionAt: true, EstimatedResolutionAt: instant, EstimateFinite: true},
		"infinite estimate": {Note: "ok", HasUnblockCondition: true, UnblockCondition: "cond", HasEstimatedResolutionAt: true, EstimatedResolutionAt: instant, EstimateFinite: false, HasValidRecipient: true},
		"sub-microsecond":   {Note: "ok", HasUnblockCondition: true, UnblockCondition: "cond", HasEstimatedResolutionAt: true, EstimatedResolutionAt: instant.Add(time.Nanosecond), EstimateFinite: true, HasValidRecipient: true},
		"year 0":            {Note: "ok", HasUnblockCondition: true, UnblockCondition: "cond", HasEstimatedResolutionAt: true, EstimatedResolutionAt: time.Date(0, 12, 31, 0, 0, 0, 0, time.UTC), EstimateFinite: true, HasValidRecipient: true},
	} {
		t.Run("unavailable/"+name, func(t *testing.T) {
			block := EvaluateInformationBlock(facts)
			if block.State != "unavailable" || block.ReasonCode == nil || *block.ReasonCode != "information_metadata_invalid" ||
				block.UnblockCondition != nil || block.EstimatedResolutionAt != nil {
				t.Fatalf("unexpected block: %+v", block)
			}
		})
	}
}
