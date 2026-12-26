import type {
  CommunityLocalizedList,
  CommunityLocalizedText,
  CommunitySkillEntry,
  CommunitySkillRepo,
  SkillSummary,
} from "@multica/core/types";
import type { SkillCategory } from "@multica/core/skills";

export function isZhLanguage(lang: string | undefined): boolean {
  return !!lang && lang.toLowerCase().startsWith("zh");
}

export function pickLocalizedText(text: CommunityLocalizedText, lang: string | undefined): string {
  return isZhLanguage(lang) ? (text.zh || text.en) : (text.en || text.zh);
}

export function pickLocalizedList(list: CommunityLocalizedList, lang: string | undefined): string[] {
  return isZhLanguage(lang) ? (list.zh?.length ? list.zh : list.en) : (list.en?.length ? list.en : list.zh);
}

export function mapCommunityCategoryToSkillCategory(category: string): SkillCategory {
  switch (category) {
    case "frontend":
      return "design";
    case "security":
      return "quality";
    case "data-stack":
      return "data";
    case "behavior":
    case "engineering":
    default:
      return "engineering";
  }
}

function readOriginUrl(skill: SkillSummary): string | null {
  const origin = skill.config?.origin;
  if (!origin || typeof origin !== "object" || Array.isArray(origin)) return null;
  const record = origin as Record<string, unknown>;
  if (typeof record.url === "string" && record.url.trim()) return record.url.trim();
  if (typeof record.source_url === "string" && record.source_url.trim()) return record.source_url.trim();
  return null;
}

export interface CommunitySkillWorkspaceMatch {
  /** Existing workspace skill whose origin matches this community skill's GitHub URL. */
  exactOriginMatch: SkillSummary | null;
  /** Existing workspace skill that already occupies the default slug name. */
  nameConflictMatch: SkillSummary | null;
}

export function findWorkspaceSkillForCommunity(
  entry: CommunitySkillEntry,
  workspaceSkills: readonly SkillSummary[],
): CommunitySkillWorkspaceMatch {
  const targetUrl = entry.github_url.toLowerCase();
  const targetSlug = entry.slug.toLowerCase();

  let exactOriginMatch: SkillSummary | null = null;
  let nameConflictMatch: SkillSummary | null = null;

  for (const ws of workspaceSkills) {
    const originUrl = readOriginUrl(ws)?.toLowerCase();
    if (originUrl && originUrl === targetUrl) {
      exactOriginMatch = ws;
    }
    if (ws.name.toLowerCase() === targetSlug) {
      nameConflictMatch = ws;
    }
  }

  return { exactOriginMatch, nameConflictMatch };
}

export function countImportedSkillsInRepo(
  repo: CommunitySkillRepo,
  workspaceSkills: readonly SkillSummary[],
): number {
  let count = 0;
  for (const entry of repo.skills) {
    const match = findWorkspaceSkillForCommunity(entry, workspaceSkills);
    if (match.exactOriginMatch || match.nameConflictMatch) {
      count++;
    }
  }
  return count;
}

export function buildUniqueCommunitySkillName(
  baseSlug: string,
  workspaceSkills: readonly SkillSummary[],
): string {
  const taken = new Set(workspaceSkills.map((s) => s.name.toLowerCase()));
  if (!taken.has(baseSlug.toLowerCase())) return baseSlug;
  for (let i = 2; i <= 50; i++) {
    const candidate = `${baseSlug}-${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${baseSlug}-${Date.now()}`;
}

export function filterCommunityRepos(
  repos: readonly CommunitySkillRepo[],
  options: { category: string | null; search: string; lang?: string },
): CommunitySkillRepo[] {
  const query = options.search.trim().toLowerCase();
  return repos.filter((repo) => {
    if (options.category && repo.category !== options.category) return false;
    if (!query) return true;
    const haystack = [
      repo.full_name,
      repo.owner,
      repo.repo,
      repo.license,
      repo.summary.zh,
      repo.summary.en,
      ...repo.skills.flatMap((s) => [s.slug, s.name.zh, s.name.en, s.summary.zh, s.summary.en]),
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });
}
