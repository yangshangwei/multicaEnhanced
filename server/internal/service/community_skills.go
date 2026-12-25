package service

import (
	"embed"
	"encoding/json"
	"io/fs"
	"path"
	"sort"
	"strings"
	"sync"
)

//go:embed all:community_skills
var communitySkillsFS embed.FS

const communitySkillsRoot = "community_skills"

type LocalizedText struct {
	Zh string `json:"zh"`
	En string `json:"en"`
}

type LocalizedList struct {
	Zh []string `json:"zh"`
	En []string `json:"en"`
}

type CommunitySkillCategory struct {
	ID    string        `json:"id"`
	Label LocalizedText `json:"label"`
}

type CommunitySkillEntry struct {
	Slug             string        `json:"slug"`
	Name             LocalizedText `json:"name"`
	Summary          LocalizedText `json:"summary"`
	UseCases         LocalizedList `json:"use_cases"`
	UsageSteps       LocalizedList `json:"usage_steps"`
	RecommendedRoles []string      `json:"recommended_roles"`
	GitHubURL        string        `json:"github_url"`
	UpstreamPath     string        `json:"upstream_path"`
	EmbeddedDir      string        `json:"embedded_dir,omitempty"`
}

type CommunitySkillRepo struct {
	ID            string                `json:"id"`
	Owner         string                `json:"owner"`
	Repo          string                `json:"repo"`
	FullName      string                `json:"full_name"`
	URL           string                `json:"url"`
	UpstreamURL   string                `json:"upstream_url,omitempty"`
	Category      string                `json:"category"`
	Mode          string                `json:"mode"` // "embedded" | "github_import"
	License       string                `json:"license"`
	StarsLabel    string                `json:"stars_label"`
	Commit        string                `json:"commit"`
	DefaultBranch string                `json:"default_branch"`
	Summary       LocalizedText         `json:"summary"`
	Skills        []CommunitySkillEntry `json:"skills"`
}

type CommunityCatalog struct {
	Version    int                      `json:"version"`
	Categories []CommunitySkillCategory `json:"categories"`
	Repos      []CommunitySkillRepo     `json:"repos"`
}

type CommunitySkillDetail struct {
	Repo        CommunitySkillRepo   `json:"repo"`
	Skill       CommunitySkillEntry  `json:"skill"`
	Content     string               `json:"content,omitempty"`
	LicenseText string               `json:"license_text,omitempty"`
	Files       []AgentSkillFileData `json:"files"`
}

var (
	communityCatalogOnce sync.Once
	communityCatalogData CommunityCatalog
	communityCatalogErr  error
)

func loadCommunityCatalog() (CommunityCatalog, error) {
	communityCatalogOnce.Do(func() {
		raw, err := fs.ReadFile(communitySkillsFS, path.Join(communitySkillsRoot, "catalog.json"))
		if err != nil {
			communityCatalogErr = err
			return
		}
		var catalog CommunityCatalog
		if err := json.Unmarshal(raw, &catalog); err != nil {
			communityCatalogErr = err
			return
		}
		communityCatalogData = catalog
	})
	return communityCatalogData, communityCatalogErr
}

// CommunitySkillCatalog returns the curated open-source community skill catalog.
func CommunitySkillCatalog() (CommunityCatalog, error) {
	return loadCommunityCatalog()
}

// CommunitySkillDetail loads the full SKILL.md, supporting reference files, and
// upstream LICENSE for a single community skill. For github_import entries,
// Content and Files are empty and the client imports directly from GitHubURL.
func CommunitySkillDetailByKey(repoID, skillSlug string) (CommunitySkillDetail, bool, error) {
	catalog, err := loadCommunityCatalog()
	if err != nil {
		return CommunitySkillDetail{}, false, err
	}
	for _, repo := range catalog.Repos {
		if repo.ID != repoID {
			continue
		}
		for _, entry := range repo.Skills {
			if entry.Slug != skillSlug {
				continue
			}
			detail := CommunitySkillDetail{
				Repo:  repo,
				Skill: entry,
				Files: []AgentSkillFileData{},
			}
			if repo.Mode != "embedded" || entry.EmbeddedDir == "" {
				return detail, true, nil
			}
			dir := path.Join(communitySkillsRoot, entry.EmbeddedDir)
			skillMD, readErr := fs.ReadFile(communitySkillsFS, path.Join(dir, "SKILL.md"))
			if readErr != nil {
				return CommunitySkillDetail{}, false, readErr
			}
			detail.Content = string(skillMD)

			if licBytes, licErr := fs.ReadFile(communitySkillsFS, path.Join(dir, "LICENSE")); licErr == nil {
				detail.LicenseText = string(licBytes)
			}

			var files []AgentSkillFileData
			walkErr := fs.WalkDir(communitySkillsFS, dir, func(p string, d fs.DirEntry, wErr error) error {
				if wErr != nil || d.IsDir() {
					return wErr
				}
				rel := strings.TrimPrefix(p, dir+"/")
				if rel == "SKILL.md" {
					return nil
				}
				data, fErr := fs.ReadFile(communitySkillsFS, p)
				if fErr != nil {
					return fErr
				}
				files = append(files, AgentSkillFileData{Path: rel, Content: string(data)})
				return nil
			})
			if walkErr != nil {
				return CommunitySkillDetail{}, false, walkErr
			}
			sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
			detail.Files = files
			return detail, true, nil
		}
	}
	return CommunitySkillDetail{}, false, nil
}
