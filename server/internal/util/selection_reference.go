package util

import (
	"encoding/json"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

const (
	selectionReferencePrefix = "<!-- multica-reference:v1:"
	selectionReferenceEnd    = "<!-- /multica-reference -->"
)

var (
	selectionReferenceEntityRe   = regexp.MustCompile(`&#(\d{1,3});`)
	selectionSourceCodeLocatorRe = regexp.MustCompile(`^/[^/]+/projects/[^/]+/code(?:\?|$)`)
	selectionBacktickRunRe       = regexp.MustCompile("`+")
)

type selectionReferenceMeta struct {
	Label       string `json:"label"`
	LocatorPath string `json:"locatorPath"`
	Kind        string `json:"kind"`
}

// FormatSelectionReferencesForAgent decodes Multica selection reference blocks
// (`<!-- multica-reference:v1:... -->`) into clean, human- and agent-readable
// Markdown before sending a task prompt to an agent.
//
// Wire storage deliberately encodes ASCII punctuation as HTML entities so
// quoted text can never trigger mention routing or Markdown command execution.
// Decoding exclusively at prompt construction time keeps routing isolated while
// avoiding 2-4x token bloat and mangled code syntax in agent prompts.
func FormatSelectionReferencesForAgent(markdown string) string {
	if !strings.Contains(markdown, selectionReferencePrefix) {
		return markdown
	}

	var out strings.Builder
	out.Grow(len(markdown))

	cursor := 0
	for cursor < len(markdown) {
		idx := strings.Index(markdown[cursor:], selectionReferencePrefix)
		if idx < 0 {
			out.WriteString(markdown[cursor:])
			break
		}
		start := cursor + idx
		out.WriteString(markdown[cursor:start])

		formatted, rawLen, ok := parseAndFormatSelectionReference(markdown[start:])
		if !ok {
			out.WriteString(selectionReferencePrefix)
			cursor = start + len(selectionReferencePrefix)
			continue
		}
		out.WriteString(formatted)
		cursor = start + rawLen
	}
	return out.String()
}

func parseAndFormatSelectionReference(s string) (formatted string, rawLen int, ok bool) {
	if !strings.HasPrefix(s, selectionReferencePrefix) {
		return "", 0, false
	}
	headerEnd := strings.Index(s, " -->\n")
	if headerEnd < 0 {
		return "", 0, false
	}
	endMarker := "\n" + selectionReferenceEnd
	endIdx := strings.Index(s[headerEnd:], endMarker)
	if endIdx < 0 {
		return "", 0, false
	}
	end := headerEnd + endIdx

	encodedMeta := s[len(selectionReferencePrefix):headerEnd]
	decodedMeta, err := url.PathUnescape(encodedMeta)
	if err != nil {
		return "", 0, false
	}
	var meta selectionReferenceMeta
	if err := json.Unmarshal([]byte(decodedMeta), &meta); err != nil || strings.TrimSpace(meta.Label) == "" {
		return "", 0, false
	}

	bodySection := s[headerEnd+len(" -->\n") : end]
	lines := strings.Split(bodySection, "\n")
	if len(lines) < 3 || !strings.HasPrefix(lines[0], "> ") || lines[1] != ">" {
		return "", 0, false
	}
	decodedLines := make([]string, 0, len(lines)-2)
	for _, line := range lines[2:] {
		if !strings.HasPrefix(line, "> ") {
			return "", 0, false
		}
		decodedLines = append(decodedLines, decodeSelectionReferenceEntities(line[2:]))
	}
	decodedText := strings.Join(decodedLines, "\n")
	rawLen = end + len(endMarker)

	isSourceCode := meta.Kind == "source_code" || selectionSourceCodeLocatorRe.MatchString(meta.LocatorPath)
	if isSourceCode {
		fence := safeMarkdownFence(decodedText)
		lang := inferSelectionCodeLang(meta.LocatorPath, meta.Label)
		var b strings.Builder
		b.WriteString("[Quoted source code: ")
		b.WriteString(meta.Label)
		b.WriteString("]\n")
		b.WriteString(fence)
		b.WriteString(lang)
		b.WriteByte('\n')
		b.WriteString(decodedText)
		b.WriteByte('\n')
		b.WriteString(fence)
		return b.String(), rawLen, true
	}

	var b strings.Builder
	b.WriteString("[Quoted reference: ")
	b.WriteString(meta.Label)
	b.WriteString("]\n")
	for i, line := range decodedLines {
		if i > 0 {
			b.WriteByte('\n')
		}
		b.WriteString("> ")
		b.WriteString(line)
	}
	return b.String(), rawLen, true
}

func decodeSelectionReferenceEntities(text string) string {
	return selectionReferenceEntityRe.ReplaceAllStringFunc(text, func(match string) string {
		numStr := match[2 : len(match)-1]
		code, err := strconv.Atoi(numStr)
		if err != nil || code < 33 || code > 126 {
			return match
		}
		return string(rune(code))
	})
}

func safeMarkdownFence(content string) string {
	maxRun := 2
	for _, run := range selectionBacktickRunRe.FindAllString(content, -1) {
		if len(run) > maxRun {
			maxRun = len(run)
		}
	}
	return strings.Repeat("`", maxRun+1)
}

func inferSelectionCodeLang(locatorPath, label string) string {
	candidate := ""
	if locatorPath != "" {
		if u, err := url.Parse(locatorPath); err == nil {
			if p := strings.TrimSpace(u.Query().Get("path")); p != "" {
				candidate = p
			}
		}
	}
	if candidate == "" {
		// Labels for source code look like "path/to/file.go:L10-L20".
		trimmed := strings.TrimSpace(label)
		if colonIdx := strings.LastIndex(trimmed, ":L"); colonIdx > 0 {
			trimmed = trimmed[:colonIdx]
		}
		candidate = trimmed
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(candidate), "."))
	switch ext {
	case "ts", "tsx", "js", "jsx", "mjs", "cjs",
		"go", "py", "rs", "rb", "java", "kt", "swift",
		"c", "h", "cc", "cpp", "hpp", "cs",
		"sql", "sh", "bash", "zsh", "yaml", "yml", "json", "toml", "xml",
		"html", "css", "scss", "md", "mdx", "vue", "svelte", "proto":
		return ext
	default:
		return ""
	}
}
