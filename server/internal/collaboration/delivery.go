package collaboration

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

// DeliveryTextLimit is the maximum UTF-8 byte length for formal human delivery
// result, basis, and decision reason text.
const DeliveryTextLimit = 65536

// ErrDeliveryEvidence indicates that retained delivery evidence is missing,
// malformed, or cannot be canonically represented.
var ErrDeliveryEvidence = errors.New("collaboration delivery evidence is unavailable")

// DeliveryTextValid reports whether text is valid UTF-8, nonblank, and within
// DeliveryTextLimit bytes.
func DeliveryTextValid(text string) bool {
	return utf8.ValidString(text) && strings.TrimSpace(text) != "" && len(text) <= DeliveryTextLimit
}

// ValidateDeliveryProse returns a fixed refusal code or "" when the formal
// delivery prose satisfies human delivery rules. Self-completion permits an
// empty basis string, while external submissions require nonblank basis prose.
func ValidateDeliveryProse(note, basis string, selfCompletion bool) string {
	if strings.TrimSpace(note) == "" {
		return "result_required"
	}
	if !utf8.ValidString(note) || len(note) > DeliveryTextLimit {
		return "result_too_large"
	}
	if selfCompletion && basis == "" {
		return ""
	}
	if strings.TrimSpace(basis) == "" {
		return "basis_required"
	}
	if !utf8.ValidString(basis) || len(basis) > DeliveryTextLimit {
		return "basis_too_large"
	}
	return ""
}

// CanonicalKnowledgeDelivery serializes a validated delivery result and basis
// into the canonical JSON representation used for delivery SHA-256 hashing.
// Field order and JSON escaping define the complete delivery hash.
func CanonicalKnowledgeDelivery(result, basis string) (string, error) {
	if !DeliveryTextValid(result) || (basis != "" && !DeliveryTextValid(basis)) || strings.ContainsRune(result, 0) || strings.ContainsRune(basis, 0) {
		return "", ErrDeliveryEvidence
	}
	raw, err := json.Marshal(struct {
		Result string `json:"result"`
		Basis  string `json:"basis"`
	}{result, basis})
	return string(raw), err
}
