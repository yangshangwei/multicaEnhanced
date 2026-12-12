package service

import (
	"encoding/json"
	"strings"
)

// A report is an assertion by a specific worker. Its presence cannot replace
// the daemon checkout receipt or the independently observed checks.
type featureReport struct {
	Commit   string   `json:"commit"`
	Verdict  string   `json:"verdict"`
	Command  string   `json:"command,omitempty"`
	Passed   *int     `json:"passed,omitempty"`
	Failed   *int     `json:"failed,omitempty"`
	Skipped  *int     `json:"skipped,omitempty"`
	MustFix  []string `json:"must_fix,omitempty"`
	Resolved []string `json:"resolved,omitempty"`
}

const featureReportFence = "```multica-delivery"

func parseFeatureReport(content, role, commit string) *featureReport {
	if strings.Count(content, featureReportFence) != 1 {
		return nil
	}
	_, tail, found := strings.Cut("\n"+strings.ReplaceAll(content, "\r\n", "\n"), "\n"+featureReportFence+"\n")
	line, closing, ok := strings.Cut(tail, "\n")
	if !found || !ok || strings.TrimSpace(closing) != "```" || len(line) > 8192 {
		return nil
	}
	// Treat repeated, misspelled and case-aliased keys as ambiguous.
	dec := json.NewDecoder(strings.NewReader(line))
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return nil
	}
	fields := map[string]bool{}
	for dec.More() {
		k, err := dec.Token()
		name, ok := k.(string)
		if err != nil || !ok || fields[name] || name != strings.ToLower(name) {
			return nil
		}
		fields[name] = true
		var value json.RawMessage
		if dec.Decode(&value) != nil || string(value) == "null" {
			return nil
		}
	}
	var r featureReport
	if json.Unmarshal([]byte(line), &r) != nil || r.Commit != commit || (r.Verdict != "pass" && r.Verdict != "fail") {
		return nil
	}
	switch role {
	case "qa-engineer":
		if len(fields) != 6 || strings.TrimSpace(r.Command) == "" || r.Passed == nil || r.Failed == nil || r.Skipped == nil || *r.Passed < 0 || *r.Failed < 0 || *r.Skipped < 0 {
			return nil
		}
		if r.Verdict == "pass" && (*r.Passed == 0 || *r.Failed != 0 || *r.Skipped != 0) {
			return nil
		}
	case "code-reviewer", "security-reviewer", "migration-reviewer", "experience-validation-engineer", "agent-evaluator":
		if len(fields) != 4 || r.MustFix == nil || r.Resolved == nil || (r.Verdict == "pass") != (len(r.MustFix) == 0) {
			return nil
		}
		// One seen set spans both arrays on purpose: a report that opens and
		// closes the same ID would cancel itself out in foldDeliveryRuns.
		seen := map[string]bool{}
		for _, ids := range [][]string{r.MustFix, r.Resolved} {
			for _, id := range ids {
				if strings.TrimSpace(id) != id || id == "" || len(id) > 96 || seen[id] {
					return nil
				}
				seen[id] = true
			}
		}
	default:
		return nil
	}
	return &r
}
