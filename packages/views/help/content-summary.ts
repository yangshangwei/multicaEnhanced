"use client";

import { useT } from "../i18n";
import type { PageGuideContext } from "./page-guide-catalog";

export interface GuideSummary {
  title: string;
  purpose: string;
  points: string[];
  distinction?: { title: string; body: string };
}

export const SETTINGS_GUIDE_VARIANTS = [
  "overview", "profile", "preferences", "notifications", "shortcuts", "tokens",
  "workspace", "members", "labels", "triage", "iterations", "billing",
  "issue-statuses", "properties", "quick-actions", "repositories", "integrations",
  "mcp", "plugins", "appearance", "daemon", "ai-services", "server", "updates", "behavior",
] as const;
export type SettingsGuideVariant = typeof SETTINGS_GUIDE_VARIANTS[number];
export function settingsGuideVariant(value?: string): SettingsGuideVariant {
  return SETTINGS_GUIDE_VARIANTS.find((key) => key === value) ?? "overview";
}

/** Reuse domain translations; only replay-specific distinctions live in help. */
export function useGuideSummary(context: PageGuideContext): GuideSummary {
  const { t: help, i18n } = useT("page-guide");
  const layout = i18n.getFixedT(null, "layout");
  const distinction = (body: string) => ({ title: help(($) => $.difference), body });
  switch (context.id) {
    case "chat": {
      const t = i18n.getFixedT(null, "chat");
      return { title: layout(($) => $.nav.chat), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.features.ideas), t(($) => $.welcome.features.context), t(($) => $.welcome.features.continue)] };
    }
    case "inbox":
    case "collaboration-notifications": {
      const view = context.variant === "archived" || context.variant === "snoozed" ? context.variant : "inbox";
      return { title: layout(($) => $.nav.inbox), purpose: help(($) => $.views.inbox[view]), points: [help(($) => $.inbox.sources.title), help(($) => $.inbox.entry.title), help(($) => $.inbox.read.title)], distinction: distinction(help(($) => $.distinctions.inbox)) };
    }
    case "my-issues": {
      const t = i18n.getFixedT(null, "my-issues");
      const purpose = context.variant === "assigned" ? t(($) => $.welcome.steps.assigned.description)
        : context.variant === "created" ? t(($) => $.welcome.steps.created.description)
          : context.variant === "agents" ? t(($) => $.welcome.steps.agents.description) : t(($) => $.welcome.description);
      return { title: layout(($) => $.nav.my_issues), purpose, points: [t(($) => $.welcome.steps.assigned.title), t(($) => $.welcome.steps.created.title), t(($) => $.welcome.steps.agents.title)] };
    }
    case "issues": {
      const t = i18n.getFixedT(null, "issues");
      const scope = context.variant === "members" || context.variant === "agents" ? context.variant : "all";
      return { title: layout(($) => $.nav.issues), purpose: help(($) => $.views.issues[scope]), points: [t(($) => $.welcome.steps.describe.title), t(($) => $.welcome.steps.assign.title), t(($) => $.welcome.steps.follow.title)] };
    }
    case "projects": {
      const t = i18n.getFixedT(null, "projects");
      return { title: layout(($) => $.nav.projects), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.steps.goal), t(($) => $.welcome.steps.assign), t(($) => $.welcome.steps.track)], distinction: distinction(help(($) => $.distinctions.projects)) };
    }
    case "iterations": {
      const t = i18n.getFixedT(null, "projects");
      return { title: layout(($) => $.nav.iterations), purpose: t(($) => $.iterations.welcome.description), points: [t(($) => $.iterations.welcome.steps.plan), t(($) => $.iterations.welcome.steps.track), t(($) => $.iterations.welcome.steps.handoff)], distinction: distinction(help(($) => $.distinctions.iterations)) };
    }
    case "triage": {
      const t = i18n.getFixedT(null, "triage");
      return { title: layout(($) => $.nav.triage), purpose: t(($) => $.welcome.description), points: [help(($) => $.triage.collect), help(($) => $.triage.review), help(($) => $.triage.accept)], distinction: distinction(help(($) => $.distinctions.triage)) };
    }
    case "agents": {
      const t = i18n.getFixedT(null, "agents");
      return { title: layout(($) => $.nav.agents), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.setup.title), t(($) => $.welcome.assignment.title), t(($) => $.welcome.delivery.title)], distinction: distinction(help(($) => $.distinctions.agents)) };
    }
    case "squads": {
      const t = i18n.getFixedT(null, "squads");
      return { title: layout(($) => $.nav.squads), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.delegation.title), t(($) => $.welcome.roles.title), t(($) => $.welcome.handoff.title)], distinction: distinction(help(($) => $.distinctions.squads)) };
    }
    case "autopilots": {
      const t = i18n.getFixedT(null, "autopilots");
      return { title: layout(($) => $.nav.autopilots), purpose: t(($) => $.welcome.description), points: [help(($) => $.automation.trigger.title), help(($) => $.automation.execution.title), help(($) => $.automation.review.title)] };
    }
    case "skills": {
      const t = i18n.getFixedT(null, "skills");
      return { title: layout(($) => $.nav.skills), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.add.title), t(($) => $.welcome.assignment.title), t(($) => $.welcome.reuse.title)], distinction: distinction(help(($) => $.distinctions.skills)) };
    }
    case "mcp": {
      const t = i18n.getFixedT(null, "settings");
      return { title: layout(($) => $.nav.mcp), purpose: t(($) => $.mcp.welcome.description), points: [t(($) => $.mcp.welcome.choose_title), t(($) => $.mcp.welcome.configure_title), t(($) => $.mcp.welcome.assign_title)], distinction: distinction(help(($) => $.distinctions.mcp)) };
    }
    case "runtimes": {
      const t = i18n.getFixedT(null, "runtimes");
      return { title: layout(($) => $.nav.runtimes), purpose: t(($) => $.welcome.description), points: [t(($) => $.welcome.desktop.title), t(($) => $.welcome.remote.title)], distinction: distinction(help(($) => $.distinctions.runtimes)) };
    }
    case "marketplace": {
      const kind = context.variant === "skills" ? "skills" : context.variant === "squad-templates" ? "squad_templates" : context.variant === "agent-templates" ? "agent_templates" : "mcp";
      return { title: layout(($) => $.nav.marketplace), purpose: layout(($) => $.marketplace.welcome.description), points: [layout(($) => $.marketplace[kind].purpose), layout(($) => $.marketplace[kind].setup), layout(($) => $.marketplace[kind].outcome)], distinction: distinction(help(($) => $.distinctions.marketplace)) };
    }
    case "usage":
      return { title: layout(($) => $.nav.usage), purpose: context.variant === "errors" ? help(($) => $.usage.errors) : help(($) => $.usage.usage), points: [help(($) => $.usage.scope), context.variant === "errors" ? help(($) => $.usage.rate) : help(($) => $.usage.cost), help(($) => $.usage.refresh)] };
    case "settings": {
      const variant = settingsGuideVariant(context.variant);
      return { title: variant === "overview" ? help(($) => $.settings.overview.title) : context.label ?? help(($) => $.settings[variant].title), purpose: help(($) => $.settings[variant].purpose), points: [help(($) => $.settings[variant].points.p1), help(($) => $.settings[variant].points.p2), help(($) => $.settings[variant].points.p3)] };
    }
    case "collaboration": {
      const t = i18n.getFixedT(null, "collaboration");
      const view = context.variant === "participating" ? "participating" : "current";
      return { title: t(($) => $.page[view]), purpose: t(($) => $.welcome[view].description), points: [t(($) => $.welcome[view].steps.first.title), t(($) => $.welcome[view].steps.second.title), t(($) => $.welcome[view].steps.third.title)], distinction: distinction(help(($) => $.distinctions.collaboration)) };
    }
  }
}
