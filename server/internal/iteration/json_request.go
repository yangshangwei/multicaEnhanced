package iteration

import "github.com/multica-ai/multica/server/internal/jsonvalidate"

// ValidateObjectJSON preserves raw intent before typed decoding: duplicate
// keys (including aliases that encoding/json would match case-insensitively),
// excessive nesting and trailing values must not disappear during decoding.
func ValidateObjectJSON(raw []byte) error {
	return jsonvalidate.ValidateObjectJSON(raw)
}
