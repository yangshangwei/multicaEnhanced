package service

import (
	"context"
	"sort"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	DefaultMaxSuggestedKnowledge = 5
	maxSuggestQueryTokens        = 10
	maxSuggestSQLCandidates      = 24
	minSuggestRelevanceScore     = 4
)

// SuggestedKnowledgeCandidate is a lightweight pointer to an active personal
// knowledge entry matched against task inputs without loading full note bodies.
type SuggestedKnowledgeCandidate struct {
	ID      string
	Kind    string
	Title   string
	Summary string
	Tags    []string
	Score   int
}

var englishSuggestStopwords = map[string]struct{}{
	"about": {}, "after": {}, "again": {}, "agent": {}, "also": {}, "always": {},
	"another": {}, "around": {}, "because": {}, "before": {}, "being": {}, "below": {},
	"between": {}, "build": {}, "change": {}, "changes": {}, "check": {}, "checks": {},
	"clean": {}, "code": {}, "comment": {}, "comments": {}, "could": {}, "create": {},
	"current": {}, "default": {}, "delete": {}, "detail": {}, "details": {}, "does": {},
	"done": {}, "during": {}, "each": {}, "edit": {}, "empty": {}, "ensure": {},
	"error": {}, "errors": {}, "every": {}, "existing": {}, "false": {}, "file": {},
	"files": {}, "first": {}, "fixed": {}, "follow": {}, "from": {}, "full": {},
	"function": {}, "have": {}, "help": {}, "here": {}, "http": {}, "https": {},
	"implement": {}, "import": {}, "include": {}, "into": {}, "issue": {}, "issues": {},
	"item": {}, "items": {}, "just": {}, "keep": {}, "know": {}, "last": {},
	"like": {}, "line": {}, "lines": {}, "list": {}, "load": {}, "local": {},
	"make": {}, "match": {}, "mention": {}, "message": {}, "mode": {}, "more": {},
	"most": {}, "move": {}, "must": {}, "name": {}, "need": {}, "needs": {},
	"never": {}, "next": {}, "none": {}, "note": {}, "notes": {}, "null": {},
	"only": {}, "open": {}, "other": {}, "over": {}, "page": {}, "part": {},
	"pass": {}, "path": {}, "please": {}, "post": {}, "project": {}, "pull": {},
	"push": {}, "query": {}, "read": {}, "really": {}, "remove": {}, "replace": {},
	"repo": {}, "request": {}, "result": {}, "return": {}, "review": {}, "right": {},
	"route": {}, "same": {}, "save": {}, "search": {}, "section": {}, "select": {},
	"send": {}, "server": {}, "service": {}, "session": {}, "should": {}, "show": {},
	"side": {}, "since": {}, "size": {}, "some": {}, "start": {}, "state": {},
	"status": {}, "step": {}, "still": {}, "stop": {}, "store": {}, "string": {},
	"support": {}, "sure": {}, "sync": {}, "system": {}, "table": {}, "take": {},
	"task": {}, "tasks": {}, "test": {}, "tests": {}, "text": {}, "than": {},
	"that": {}, "their": {}, "them": {}, "then": {}, "there": {}, "these": {},
	"they": {}, "this": {}, "time": {}, "title": {}, "today": {}, "tool": {},
	"true": {}, "type": {}, "under": {}, "unit": {}, "until": {}, "update": {},
	"updated": {}, "used": {}, "user": {}, "users": {}, "using": {}, "value": {},
	"values": {}, "verify": {}, "version": {}, "very": {}, "view": {}, "want": {},
	"well": {}, "were": {}, "what": {}, "when": {}, "where": {}, "which": {},
	"while": {}, "will": {}, "with": {}, "within": {}, "without": {}, "work": {},
	"working": {}, "workspace": {}, "would": {}, "write": {}, "your": {},
}

var cjkSuggestStopwords = map[string]struct{}{
	"这个": {}, "那个": {}, "需要": {}, "可以": {}, "一下": {}, "进行": {},
	"问题": {}, "处理": {}, "使用": {}, "我们": {}, "已经": {}, "没有": {},
	"如果": {}, "然后": {}, "但是": {}, "因为": {}, "所以": {}, "或者": {},
	"以及": {}, "关于": {}, "通过": {}, "目前": {}, "现在": {}, "直接": {},
	"确认": {}, "修改": {}, "更新": {}, "新增": {}, "删除": {}, "查看": {},
	"检查": {}, "帮我": {}, "请帮": {}, "帮忙": {}, "一下吧": {}, "任务": {},
	"代码": {}, "文件": {}, "内容": {}, "页面": {}, "功能": {}, "支持": {},
}

// ExtractKnowledgeMatchTokens extracts high-signal ASCII and CJK search tokens
// from task inputs (titles, descriptions, comments, prompts) for zero-vector-DB
// personal knowledge suggestion.
func ExtractKnowledgeMatchTokens(texts []string) []string {
	seen := make(map[string]struct{})
	var tokens []string
	addToken := func(tok string) {
		if len(tokens) >= maxSuggestQueryTokens {
			return
		}
		if _, dup := seen[tok]; dup {
			return
		}
		seen[tok] = struct{}{}
		tokens = append(tokens, tok)
	}

	var asciiBuf strings.Builder
	var cjkBuf []rune

	flushASCII := func() {
		if asciiBuf.Len() == 0 {
			return
		}
		raw := strings.Trim(strings.ToLower(asciiBuf.String()), "_-")
		asciiBuf.Reset()
		if len(raw) < 4 || len(raw) > 48 {
			return
		}
		if _, stop := englishSuggestStopwords[raw]; stop {
			return
		}
		// Require at least one letter so pure timestamps/numbers don't match noise.
		hasLetter := false
		for _, r := range raw {
			if r >= 'a' && r <= 'z' {
				hasLetter = true
				break
			}
		}
		if !hasLetter {
			return
		}
		addToken(raw)
	}

	flushCJK := func() {
		if len(cjkBuf) < 2 {
			cjkBuf = cjkBuf[:0]
			return
		}
		n := len(cjkBuf)
		if n <= 6 {
			term := string(cjkBuf)
			if _, stop := cjkSuggestStopwords[term]; !stop {
				addToken(term)
			}
			// For 4-6 rune CJK phrases also add leading/trailing 2-rune stems so
			// compound phrases like "知识库检索" match "知识库" or "检索".
			if n >= 4 {
				for _, sub := range []string{string(cjkBuf[:2]), string(cjkBuf[n-2:])} {
					if _, stop := cjkSuggestStopwords[sub]; !stop {
						addToken(sub)
					}
				}
			}
		} else {
			// Split longer CJK runs into non-overlapping 2-rune & 3-rune probes.
			for i := 0; i+2 <= n && len(tokens) < maxSuggestQueryTokens; i += 2 {
				end := i + 3
				if end > n {
					end = n
				}
				if end-i >= 2 {
					sub := string(cjkBuf[i:end])
					if _, stop := cjkSuggestStopwords[sub]; !stop {
						addToken(sub)
					}
				}
			}
		}
		cjkBuf = cjkBuf[:0]
	}

	for _, text := range texts {
		// Strip mention URLs so UUID fragments never pollute search tokens.
		cleaned := util.MentionRe.ReplaceAllString(text, " ")
		for _, r := range cleaned {
			switch {
			case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-':
				flushCJK()
				asciiBuf.WriteRune(r)
			case unicode.Is(unicode.Han, r):
				flushASCII()
				cjkBuf = append(cjkBuf, r)
			default:
				flushASCII()
				flushCJK()
			}
			if len(tokens) >= maxSuggestQueryTokens {
				return tokens
			}
		}
		flushASCII()
		flushCJK()
	}
	return tokens
}

// SuggestKnowledgeForTask queries active personal knowledge notes owned by
// `ownerUserID` matching high-signal tokens from the task input, scores them
// deterministically, filters out weak/coincidental matches, and returns Top N
// lightweight pointers (never including note bodies).
func (s *PersonalKnowledgeService) SuggestKnowledgeForTask(
	ctx context.Context,
	ownerUserID pgtype.UUID,
	texts []string,
	excludeIDs []pgtype.UUID,
	maxItems int,
) ([]SuggestedKnowledgeCandidate, error) {
	if s == nil || s.Queries == nil || !ownerUserID.Valid {
		return nil, nil
	}
	if maxItems <= 0 {
		maxItems = DefaultMaxSuggestedKnowledge
	}

	tokens := ExtractKnowledgeMatchTokens(texts)
	if len(tokens) == 0 {
		return nil, nil
	}

	likePatterns := make([]string, 0, len(tokens))
	for _, tok := range tokens {
		likePatterns = append(likePatterns, "%"+EscapeKnowledgeLikePattern(tok)+"%")
	}
	if excludeIDs == nil {
		excludeIDs = []pgtype.UUID{}
	}

	rows, err := s.Queries.MatchSuggestedKnowledgeCatalogByOwner(ctx, db.MatchSuggestedKnowledgeCatalogByOwnerParams{
		OwnerUserID:  ownerUserID,
		ExcludeIds:   excludeIDs,
		QueryTokens:  tokens,
		LikePatterns: likePatterns,
		PageLimit:    maxSuggestSQLCandidates,
	})
	if err != nil || len(rows) == 0 {
		return nil, err
	}

	tokenSet := make(map[string]struct{}, len(tokens))
	for _, tok := range tokens {
		tokenSet[tok] = struct{}{}
	}

	type scoredRow struct {
		row   db.MatchSuggestedKnowledgeCatalogByOwnerRow
		score int
	}
	scored := make([]scoredRow, 0, len(rows))
	for _, row := range rows {
		lowerTitle := strings.ToLower(row.Title)
		lowerSummary := strings.ToLower(row.Summary)

		score := 0
		for _, tag := range row.Tags {
			if _, hit := tokenSet[strings.ToLower(tag)]; hit {
				score += 6
			}
		}
		for _, tok := range tokens {
			if strings.Contains(lowerTitle, tok) {
				score += 4
			}
			if strings.Contains(lowerSummary, tok) {
				score += 2
			}
		}
		if score == 0 {
			// Body-only SQL match without title/summary/tag corroboration stays below
			// threshold to prevent noisy false positives on unrelated tasks.
			score = 1
		}
		if score >= minSuggestRelevanceScore && (row.Kind == KnowledgeKindCard || row.Kind == KnowledgeKindMemory) {
			score += 1
		}
		if score < minSuggestRelevanceScore {
			continue
		}
		scored = append(scored, scoredRow{row: row, score: score})
	}

	if len(scored) == 0 {
		return nil, nil
	}

	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].row.UpdatedAt.Time.After(scored[j].row.UpdatedAt.Time)
	})

	if len(scored) > maxItems {
		scored = scored[:maxItems]
	}

	out := make([]SuggestedKnowledgeCandidate, 0, len(scored))
	for _, item := range scored {
		kind := item.row.Kind
		if kind == "" {
			kind = KnowledgeKindNote
		}
		tags := item.row.Tags
		if tags == nil {
			tags = []string{}
		}
		out = append(out, SuggestedKnowledgeCandidate{
			ID:      util.UUIDToString(item.row.ID),
			Kind:    kind,
			Title:   item.row.Title,
			Summary: item.row.Summary,
			Tags:    tags,
			Score:   item.score,
		})
	}
	return out, nil
}
