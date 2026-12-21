package jsonvalidate

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"unicode"
)

// ReadCanonicalJSON decodes a single JSON value with json.Number preservation,
// rejecting duplicate object keys, nesting beyond depth 64, and trailing tokens.
func ReadCanonicalJSON(raw []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	value, err := readCanonicalValue(decoder, 0)
	if err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, fmt.Errorf("expected one JSON value")
	}
	return value, nil
}

// Token decoding rejects duplicate object keys instead of silently replacing
// an earlier intent with a later field before hashing.
func readCanonicalValue(decoder *json.Decoder, depth int) (any, error) {
	if depth > 64 {
		return nil, fmt.Errorf("JSON nesting is too deep")
	}
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	delimiter, ok := token.(json.Delim)
	if !ok {
		return token, nil
	}
	switch delimiter {
	case '{':
		object := make(map[string]any)
		for decoder.More() {
			keyToken, err := decoder.Token()
			if err != nil {
				return nil, err
			}
			key, ok := keyToken.(string)
			if !ok {
				return nil, fmt.Errorf("invalid object key")
			}
			if _, exists := object[key]; exists {
				return nil, fmt.Errorf("duplicate field %q", key)
			}
			value, err := readCanonicalValue(decoder, depth+1)
			if err != nil {
				return nil, err
			}
			object[key] = value
		}
		if _, err := decoder.Token(); err != nil {
			return nil, err
		}
		return object, nil
	case '[':
		array := make([]any, 0)
		for decoder.More() {
			value, err := readCanonicalValue(decoder, depth+1)
			if err != nil {
				return nil, err
			}
			array = append(array, value)
		}
		if _, err := decoder.Token(); err != nil {
			return nil, err
		}
		return array, nil
	default:
		return nil, fmt.Errorf("unexpected JSON delimiter")
	}
}

// ValidateObjectJSON preserves raw intent before typed decoding: duplicate
// keys (including aliases that encoding/json would match case-insensitively),
// excessive nesting and trailing values must not disappear during decoding.
func ValidateObjectJSON(raw []byte) error {
	value, err := ReadCanonicalJSON(raw)
	if err != nil {
		return err
	}
	if _, ok := value.(map[string]any); !ok {
		return fmt.Errorf("request must be an object")
	}
	return validateObjectAliases(value)
}

func validateObjectAliases(value any) error {
	switch value := value.(type) {
	case map[string]any:
		seen := map[string]bool{}
		for key, child := range value {
			folded := foldJSONField(key)
			if seen[folded] {
				return fmt.Errorf("duplicate field alias %q", key)
			}
			seen[folded] = true
			if err := validateObjectAliases(child); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range value {
			if err := validateObjectAliases(child); err != nil {
				return err
			}
		}
	}
	return nil
}

// Match encoding/json's Unicode simple-fold aliases, including long s and
// Kelvin sign, rather than only ASCII or lowercase conversion.
func foldJSONField(key string) string {
	var folded strings.Builder
	for _, r := range key {
		smallest := r
		for next := unicode.SimpleFold(r); next != r; next = unicode.SimpleFold(next) {
			if next < smallest {
				smallest = next
			}
		}
		folded.WriteRune(smallest)
	}
	return folded.String()
}
