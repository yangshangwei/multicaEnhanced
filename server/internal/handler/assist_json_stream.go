package handler

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const (
	assistStreamMaxRawBytes     = 180000
	assistStreamMaxTextRunes    = 30000
	assistStreamMaxTitleRunes   = 500
	assistStreamMaxArrayItems   = 12
	assistStreamMaxRecommendRaw = 32 * 1024
)

// assistJSONFieldStream incrementally extracts selected top-level string fields
// and top-level array object elements from a streamed JSON object. Unknown keys
// (including reasoning/thinking fields) are ignored. All emitted items are
// provisional previews; callers still run full validation before emitting done.
type assistJSONFieldStream struct {
	maxRawBytes  int
	stringFields map[string]int // field name -> max runes
	arrayField   string         // optional top-level array of objects to capture
	maxItems     int

	rawBytes int
	depth    int

	expectKey bool
	key       string
	inString  bool
	stringKey bool
	escaped   bool
	keyBytes  []byte

	activeStringField string
	seenStrings       map[string]bool
	stringRunes       map[string]int
	utf8Tail          string
	decoder           descriptionJSONString

	inTargetArray   bool
	seenArray       bool
	capturingObject bool
	objectBuf       []byte
	itemCount       int
}

type assistJSONDelta struct {
	Field string
	Text  string
}

type assistJSONStreamResult struct {
	Deltas  []assistJSONDelta
	Objects []json.RawMessage
}

func newDraftJSONStream() *assistJSONFieldStream {
	return &assistJSONFieldStream{
		maxRawBytes: assistStreamMaxRawBytes,
		stringFields: map[string]int{
			"title":       assistStreamMaxTitleRunes,
			"description": assistStreamMaxTextRunes,
		},
		arrayField:  "criteria",
		maxItems:    assistStreamMaxArrayItems,
		seenStrings: make(map[string]bool),
		stringRunes: make(map[string]int),
	}
}

func newRecommendJSONStream() *assistJSONFieldStream {
	return &assistJSONFieldStream{
		maxRawBytes:  assistStreamMaxRecommendRaw,
		stringFields: nil,
		arrayField:   "recommendations",
		maxItems:     3,
		seenStrings:  make(map[string]bool),
		stringRunes:  make(map[string]int),
	}
}

func (s *assistJSONFieldStream) Push(fragment string) (assistJSONStreamResult, error) {
	var res assistJSONStreamResult
	s.rawBytes += len(fragment)
	if s.rawBytes > s.maxRawBytes {
		return res, errDescriptionStreamOutput
	}

	var currentField string
	var output strings.Builder
	flushString := func(closed bool) error {
		if currentField == "" && output.Len() == 0 && s.utf8Tail == "" {
			return nil
		}
		field := currentField
		if field == "" {
			field = s.activeStringField
		}
		decoded := s.utf8Tail + output.String()
		output.Reset()
		end := 0
		for end < len(decoded) && utf8.FullRuneInString(decoded[end:]) {
			r, size := utf8.DecodeRuneInString(decoded[end:])
			if r == utf8.RuneError && size == 1 {
				return errDescriptionStreamOutput
			}
			end += size
			s.stringRunes[field]++
		}
		s.utf8Tail = decoded[end:]
		if maxRunes, ok := s.stringFields[field]; ok && s.stringRunes[field] > maxRunes {
			return errDescriptionStreamOutput
		}
		if closed && s.utf8Tail != "" {
			return errDescriptionStreamOutput
		}
		if end > 0 {
			res.Deltas = append(res.Deltas, assistJSONDelta{Field: field, Text: decoded[:end]})
		}
		return nil
	}

	for i := 0; i < len(fragment); i++ {
		c := fragment[i]
		if s.capturingObject {
			s.objectBuf = append(s.objectBuf, c)
			if s.inString {
				if s.escaped {
					s.escaped = false
					continue
				}
				if c == '\\' {
					s.escaped = true
					continue
				}
				if c == '"' {
					s.inString = false
				}
				continue
			}
			switch c {
			case '"':
				s.inString = true
			case '{', '[':
				s.depth++
			case '}', ']':
				s.depth--
				if s.depth < 0 {
					return res, errDescriptionStreamOutput
				}
				if s.depth == 2 && c == '}' {
					s.capturingObject = false
					s.itemCount++
					if s.maxItems > 0 && s.itemCount > s.maxItems {
						return res, errDescriptionStreamOutput
					}
					raw := make([]byte, len(s.objectBuf))
					copy(raw, s.objectBuf)
					s.objectBuf = s.objectBuf[:0]
					res.Objects = append(res.Objects, json.RawMessage(raw))
				}
			}
			continue
		}

		if s.inString {
			if s.activeStringField != "" {
				currentField = s.activeStringField
				closed, err := s.decoder.push(c, &output)
				if err != nil {
					return res, err
				}
				if closed {
					if err := flushString(true); err != nil {
						return res, err
					}
					s.inString = false
					s.activeStringField = ""
					s.decoder = descriptionJSONString{}
					currentField = ""
				}
				continue
			}
			if s.stringKey {
				s.keyBytes = append(s.keyBytes, c)
			}
			if s.escaped {
				s.escaped = false
				continue
			}
			if c == '\\' {
				s.escaped = true
				continue
			}
			if c == '"' {
				s.inString = false
				if s.stringKey {
					if err := json.Unmarshal(s.keyBytes, &s.key); err != nil {
						return res, errDescriptionStreamOutput
					}
					s.stringKey = false
					s.expectKey = false
				}
			}
			continue
		}

		switch c {
		case '{':
			s.depth++
			if s.depth == 1 {
				s.expectKey = true
			} else if s.depth == 3 && s.inTargetArray {
				s.capturingObject = true
				s.objectBuf = append(s.objectBuf[:0], '{')
			}
		case '[':
			s.depth++
			if s.depth == 2 && s.arrayField != "" && s.key == s.arrayField {
				if s.seenArray {
					return res, errDescriptionStreamOutput
				}
				s.seenArray = true
				s.inTargetArray = true
			}
		case '}':
			s.depth--
			if s.depth < 0 {
				return res, errDescriptionStreamOutput
			}
		case ']':
			if s.depth == 2 && s.inTargetArray {
				s.inTargetArray = false
			}
			s.depth--
			if s.depth < 0 {
				return res, errDescriptionStreamOutput
			}
		case ',':
			if s.depth == 1 {
				s.expectKey = true
				s.key = ""
			}
		case '"':
			s.inString = true
			if s.depth == 1 && s.expectKey {
				s.stringKey = true
				s.keyBytes = []byte{'"'}
			} else if s.depth == 1 && s.stringFields != nil {
				if _, wanted := s.stringFields[s.key]; wanted {
					if s.seenStrings[s.key] {
						return res, errDescriptionStreamOutput
					}
					s.seenStrings[s.key] = true
					s.activeStringField = s.key
					s.decoder = descriptionJSONString{}
				}
			}
		}
	}

	if s.activeStringField != "" {
		if err := flushString(false); err != nil {
			return res, err
		}
	}

	return res, nil
}
