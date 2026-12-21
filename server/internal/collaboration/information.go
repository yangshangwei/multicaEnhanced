package collaboration

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// InformationTextLimit is the maximum UTF-8 byte length for information
// request notes and unblock conditions.
const InformationTextLimit = 4096

var informationEstimatePattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$`)

// InformationBlockValue holds validated managed information-request metadata.
type InformationBlockValue struct {
	Condition string
	Estimate  time.Time
}

// InformationBlock is the wire projection of structured human information-block
// metadata on a handoff record.
type InformationBlock struct {
	ProtocolVersion       int     `json:"protocol_version"`
	State                 string  `json:"state"`
	UnblockCondition      *string `json:"unblock_condition,omitempty"`
	EstimatedResolutionAt *string `json:"estimated_resolution_at,omitempty"`
	ReasonCode            *string `json:"reason_code,omitempty"`
}

// InformationRowFacts carries plain persistence facts from an issue_handoff row
// so block state evaluation remains free of database types.
type InformationRowFacts struct {
	Note                     string
	HasUnblockCondition      bool
	UnblockCondition         string
	HasEstimatedResolutionAt bool
	EstimatedResolutionAt    time.Time
	EstimateFinite           bool
	HasValidRecipient        bool
}

// InformationTextValid reports whether value is valid nonblank UTF-8 without
// NUL runes and within InformationTextLimit bytes.
func InformationTextValid(value string) bool {
	return utf8.ValidString(value) && len(value) <= InformationTextLimit && strings.TrimSpace(value) != "" && !strings.ContainsRune(value, 0)
}

// InformationEstimateValid reports whether value falls in UTC years 1..9999
// with microsecond precision.
func InformationEstimateValid(value time.Time) bool {
	year := value.UTC().Year()
	return year >= 1 && year <= 9999 && value.Equal(value.Truncate(time.Microsecond))
}

// ParseInformationEstimate validates a timezone-bearing RFC3339 timestamp with
// 0..6 fractional digits, UTC year in 1..9999, and microsecond precision, and
// returns its UTC instant.
func ParseInformationEstimate(raw string) (time.Time, bool) {
	if !informationEstimatePattern.MatchString(raw) {
		return time.Time{}, false
	}
	if !strings.HasSuffix(raw, "Z") {
		offset := raw[len(raw)-5:]
		hours, e1 := strconv.Atoi(offset[:2])
		minutes, e2 := strconv.Atoi(offset[3:])
		if e1 != nil || e2 != nil || hours > 23 || minutes > 59 {
			return time.Time{}, false
		}
	}
	value, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil || value.Year() < 1 || !InformationEstimateValid(value) {
		return time.Time{}, false
	}
	return value.UTC(), true
}

// ValidateInformationMetadata validates human information-request metadata.
// Missing legacy fields retain their old digest when managed is false. The
// caller checks the final database clock only for a new write after
// original-operation recovery.
func ValidateInformationMetadata(note string, condition, estimate *string, managed bool) (*InformationBlockValue, string) {
	if condition == nil && estimate == nil {
		if managed {
			return nil, "information_metadata_required"
		}
		return nil, ""
	}
	if condition == nil || estimate == nil || !InformationTextValid(note) || !InformationTextValid(*condition) {
		return nil, "information_metadata_invalid"
	}
	instant, valid := ParseInformationEstimate(*estimate)
	if !valid {
		return nil, "information_metadata_invalid"
	}
	return &InformationBlockValue{Condition: *condition, Estimate: instant}, ""
}

// FormatInformationTime formats an instant in canonical UTC microsecond RFC3339.
func FormatInformationTime(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000000Z")
}

// EvaluateInformationBlock projects persisted handoff row facts into the v1
// InformationBlock state ("legacy", "complete", or "unavailable").
func EvaluateInformationBlock(facts InformationRowFacts) InformationBlock {
	out := InformationBlock{ProtocolVersion: 1, State: "legacy"}
	if !facts.HasUnblockCondition && !facts.HasEstimatedResolutionAt {
		return out
	}
	if facts.HasUnblockCondition && facts.HasEstimatedResolutionAt && InformationTextValid(facts.Note) && InformationTextValid(facts.UnblockCondition) &&
		facts.HasValidRecipient && facts.EstimateFinite && InformationEstimateValid(facts.EstimatedResolutionAt) {
		condition := facts.UnblockCondition
		estimate := FormatInformationTime(facts.EstimatedResolutionAt)
		out.State, out.UnblockCondition, out.EstimatedResolutionAt = "complete", &condition, &estimate
		return out
	}
	code := "information_metadata_invalid"
	out.State, out.ReasonCode = "unavailable", &code
	return out
}
