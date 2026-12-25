package service

import (
	"encoding/json"
	"io/fs"
	"path"
	"path/filepath"
	"strings"
	"testing"
)

func TestCommunitySkillCatalogCompliance(t *testing.T) {
	catalog, err := CommunitySkillCatalog()
	if err != nil {
		t.Fatalf("CommunitySkillCatalog failed: %v", err)
	}
	if len(catalog.Categories) == 0 {
		t.Fatal("expected non-empty categories")
	}
	if len(catalog.Repos) < 16 {
		t.Fatalf("expected at least 16 repos, got %d", len(catalog.Repos))
	}

	categorySet := map[string]bool{}
	for _, c := range catalog.Categories {
		if c.ID == "" || c.Label.Zh == "" || c.Label.En == "" {
			t.Fatalf("invalid category: %+v", c)
		}
		categorySet[c.ID] = true
	}

	disallowedExts := map[string]bool{
		".sh": true, ".py": true, ".js": true, ".cjs": true, ".mjs": true,
		".ts": true, ".tsx": true, ".go": true, ".rs": true, ".exe": true,
	}

	embeddedCount := 0
	githubImportCount := 0
	for _, repo := range catalog.Repos {
		if !categorySet[repo.Category] {
			t.Errorf("repo %s references unknown category %q", repo.ID, repo.Category)
		}
		if repo.Mode != "embedded" && repo.Mode != "github_import" {
			t.Errorf("repo %s has invalid mode %q", repo.ID, repo.Mode)
		}
		if len(repo.Skills) == 0 {
			t.Errorf("repo %s has no skills", repo.ID)
		}
		for _, entry := range repo.Skills {
			if !strings.HasPrefix(entry.GitHubURL, "https://github.com/") {
				t.Errorf("skill %s/%s has invalid github_url %q", repo.ID, entry.Slug, entry.GitHubURL)
			}
			detail, found, err := CommunitySkillDetailByKey(repo.ID, entry.Slug)
			if err != nil || !found {
				t.Fatalf("CommunitySkillDetailByKey(%s, %s) failed: found=%v err=%v", repo.ID, entry.Slug, found, err)
			}
			if repo.Mode == "embedded" {
				embeddedCount++
				if strings.TrimSpace(detail.Content) == "" {
					t.Errorf("embedded skill %s/%s has empty SKILL.md", repo.ID, entry.Slug)
				}
				if strings.TrimSpace(detail.LicenseText) == "" {
					t.Errorf("embedded skill %s/%s is missing LICENSE", repo.ID, entry.Slug)
				}
				dir := path.Join(communitySkillsRoot, entry.EmbeddedDir)
				upstreamBytes, err := fs.ReadFile(communitySkillsFS, path.Join(dir, "UPSTREAM.json"))
				if err != nil {
					t.Errorf("embedded skill %s/%s missing UPSTREAM.json: %v", repo.ID, entry.Slug, err)
				} else {
					var meta map[string]any
					if err := json.Unmarshal(upstreamBytes, &meta); err != nil {
						t.Errorf("embedded skill %s/%s invalid UPSTREAM.json: %v", repo.ID, entry.Slug, err)
					}
					for _, k := range []string{"repo", "url", "commit", "license"} {
						if v, ok := meta[k].(string); !ok || strings.TrimSpace(v) == "" {
							t.Errorf("embedded skill %s/%s UPSTREAM.json missing %q", repo.ID, entry.Slug, k)
						}
					}
				}
				_ = fs.WalkDir(communitySkillsFS, dir, func(p string, d fs.DirEntry, wErr error) error {
					if wErr != nil || d.IsDir() {
						return wErr
					}
					ext := strings.ToLower(filepath.Ext(d.Name()))
					if disallowedExts[ext] {
						t.Errorf("embedded skill %s/%s contains disallowed script file %q", repo.ID, entry.Slug, p)
					}
					return nil
				})
			} else {
				githubImportCount++
				if entry.EmbeddedDir != "" {
					t.Errorf("github_import skill %s/%s must not set embedded_dir", repo.ID, entry.Slug)
				}
			}
		}
	}

	if embeddedCount < 40 {
		t.Fatalf("expected at least 40 embedded skills, got %d", embeddedCount)
	}
	if githubImportCount < 1 {
		t.Fatalf("expected at least 1 github_import skill, got %d", githubImportCount)
	}
}
