package collaboration

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"

	"github.com/google/uuid"
)

// MaxPersonalWorkSourceRefs bounds the number of explicit source references in
// a personal-work issue creation request.
const MaxPersonalWorkSourceRefs = 32

// PersonalWorkSourceRef names a pinned memory or comment snapshot copied into
// a handler's personal development issue draft.
type PersonalWorkSourceRef struct {
	Kind      string `json:"kind"`
	Version   string `json:"version"`
	SHA256    string `json:"sha256"`
	CommentID string `json:"comment_id,omitempty"`
}

// ValidatePersonalWorkSourceRefs validates personal-work source references and
// returns "" when valid or "invalid_personal_work_inputs" on any format, bound,
// or duplicate violation.
func ValidatePersonalWorkSourceRefs(refs []PersonalWorkSourceRef) string {
	if refs == nil || len(refs) > MaxPersonalWorkSourceRefs {
		return "invalid_personal_work_inputs"
	}
	seen := make(map[string]bool)
	for _, ref := range refs {
		version, err := strconv.ParseInt(ref.Version, 10, 64)
		if err != nil || version < 1 || strconv.FormatInt(version, 10) != ref.Version {
			return "invalid_personal_work_inputs"
		}
		hash, err := hex.DecodeString(ref.SHA256)
		if err != nil || len(hash) != sha256.Size || hex.EncodeToString(hash) != ref.SHA256 {
			return "invalid_personal_work_inputs"
		}
		key := ref.Kind
		switch ref.Kind {
		case "memory":
			if ref.CommentID != "" {
				return "invalid_personal_work_inputs"
			}
		case "comment":
			id, err := uuid.Parse(ref.CommentID)
			if err != nil || id.String() != ref.CommentID {
				return "invalid_personal_work_inputs"
			}
			key += ":" + ref.CommentID + ":" + ref.Version
		default:
			return "invalid_personal_work_inputs"
		}
		if seen[key] {
			return "invalid_personal_work_inputs"
		}
		seen[key] = true
	}
	return ""
}
