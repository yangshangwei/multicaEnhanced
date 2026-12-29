import {
  Boxes,
  Braces,
  CodeXml,
  Compass,
  Database,
  Focus,
  Layers3,
  LockKeyhole,
  MessageSquareText,
  Package,
  Palette,
  PenLine,
  Scissors,
  ShieldCheck,
  Sparkles,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { SkillCategory } from "@multica/core/skills";
import type { CommunitySkillRepo } from "@multica/core/types";
import { SKILL_CATEGORY_TONE } from "./skill-presentation-icon";

const CATEGORY_PRESENTATION = new Map<string, { icon: LucideIcon; category: SkillCategory }>([
  ["behavior", { icon: Compass, category: "research" }],
  ["engineering", { icon: CodeXml, category: "engineering" }],
  ["security", { icon: ShieldCheck, category: "quality" }],
  ["frontend", { icon: Palette, category: "design" }],
  ["data-stack", { icon: Database, category: "data" }],
]);

const REPO_ICONS = new Map<string, LucideIcon>([
  ["backnotprop-pstack", Layers3],
  ["dietrichgebert-ponytail", Scissors],
  ["juliusbrussee-caveman", MessageSquareText],
  ["ayghri-i-have-adhd", Focus],
  ["obra-superpowers", Workflow],
  ["mattpocock-skills", Braces],
  ["openai-skills", LockKeyhole],
  ["emilkowalski-skills", Sparkles],
  ["antfu-skills", Boxes],
  ["blader-humanizer", PenLine],
]);

// Repository display tones do not change the category saved when importing a skill.
export function getCommunityRepoPresentation(
  repo: Pick<CommunitySkillRepo, "id" | "category">,
): { icon: LucideIcon; tone: string } {
  const presentation = CATEGORY_PRESENTATION.get(repo.category);
  const tone = SKILL_CATEGORY_TONE[presentation?.category ?? "other"];
  return {
    icon: REPO_ICONS.get(repo.id) ?? presentation?.icon ?? Package,
    tone: `${tone.bg} ${tone.text}`,
  };
}
