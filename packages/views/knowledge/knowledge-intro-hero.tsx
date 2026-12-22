"use client";

import {
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronUp,
  GitBranch,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { KnowledgeDocumentKind } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { KnowledgeKindIcon } from "./knowledge-property-pickers";

export interface KnowledgeIntroHeroProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  draftCount: number;
  onSelectKind: (kind: KnowledgeDocumentKind) => void;
  onOpenDrafts: () => void;
}

/**
 * Minimal editorial line illustration for the AI-Native Knowledge Base hero.
 * Uses only semantic CSS tokens so light and dark themes stay balanced.
 */
function KnowledgeIntroIllustration({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 310 116"
      fill="none"
      aria-hidden="true"
      className={cn("h-28 w-[288px] shrink-0 select-none", className)}
    >
      {/* Left scalloped dashed badge: lightbulb (memory) */}
      <g transform="translate(6, 26)">
        <path
          d="M30 4c3 0 4.8 2.8 7.5 3.6 2.8.8 5.8-.7 7.9 1.4 2.1 2.1.6 5.1 1.4 7.9.8 2.7 3.6 4.5 3.6 7.5s-2.8 4.8-3.6 7.5c-.8 2.8.7 5.8-1.4 7.9-2.1 2.1-5.1.6-7.9 1.4-2.7.8-4.5 3.6-7.5 3.6s-4.8-2.8-7.5-3.6c-2.8-.8-5.8.7-7.9-1.4-2.1-2.1-.6-5.1-1.4-7.9-.8-2.7-3.6-4.5-3.6-7.5s2.8-4.8 3.6-7.5c.8-2.8-.7-5.8 1.4-7.9 2.1-2.1 5.1-.6 7.9-1.4C25.2 6.8 27 4 30 4Z"
          fill="var(--surface)"
          stroke="var(--surface-border)"
          strokeWidth="1.35"
          strokeDasharray="3.5 3"
        />
        <g
          transform="translate(20, 14)"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M10 1.5a6 6 0 0 0-3.9 10.6c.7.6 1.1 1.4 1.2 2.3V15.5h5.4v-1.1c.1-.9.5-1.7 1.2-2.3A6 6 0 0 0 10 1.5Z" />
          <path d="M7.6 18.2h4.8" />
          <path d="M8.6 20.6h2.8" />
        </g>
      </g>

      {/* Center tilted open book wireframe */}
      <g
        transform="translate(80, 14)"
        style={{
          filter: "drop-shadow(0 8px 16px rgb(15 23 42 / 0.06))",
        }}
      >
        <g transform="rotate(-3 63 45)">
          <rect
            x="2"
            y="5"
            width="60"
            height="80"
            rx="5"
            fill="var(--surface)"
            stroke="var(--surface-border)"
            strokeWidth="1.2"
          />
          <rect
            x="62"
            y="5"
            width="60"
            height="80"
            rx="5"
            fill="var(--surface)"
            stroke="var(--surface-border)"
            strokeWidth="1.2"
          />
          <line
            x1="62"
            y1="8"
            x2="62"
            y2="82"
            stroke="var(--surface-border)"
            strokeWidth="1"
          />
          <rect
            x="13"
            y="18"
            width="22"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="13"
            y="25"
            width="14"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="13"
            y="38"
            width="38"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="13"
            y="45"
            width="38"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="13"
            y="52"
            width="38"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="13"
            y="59"
            width="28"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="74"
            y="34"
            width="37"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="74"
            y="41"
            width="37"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="74"
            y="48"
            width="33"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <rect
            x="74"
            y="55"
            width="24"
            height="3.2"
            rx="1.6"
            fill="var(--surface-border)"
          />
          <path
            d="M72 73c3.5-2.8 6.5-3.6 9.2-1 1.8 1.7 4.4-2.8 8-1.8 2.8.8 5.4-1.4 8.2-2.2 2.4-.7 4.6 1 7.4-.6"
            stroke="var(--faint-foreground)"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </g>

      {/* Bottom-right brand-tinted scalloped badge: book */}
      <g transform="translate(204, 56)">
        <path
          d="M25 3c2.6 0 4.1 2.3 6.4 3 2.3.7 4.9-.6 6.7 1.2 1.8 1.8.5 4.4 1.2 6.7.7 2.3 3 3.8 3 6.4s-2.3 4.1-3 6.4c-.7 2.3.6 4.9-1.2 6.7-1.8 1.8-4.4.5-6.7 1.2-2.3.7-3.8 3-6.4 3s-4.1-2.3-6.4-3c-2.3-.7-4.9.6-6.7-1.2-1.8-1.8-.5-4.4-1.2-6.7-.7-2.3-3-3.8-3-6.4s2.3-4.1 3-6.4c.7-2.3-.6-4.9 1.2-6.7 1.8-1.8 4.4-.5 6.7-1.2C20.9 5.3 22.4 3 25 3Z"
          fill="color-mix(in oklch, var(--brand) 14%, var(--surface))"
        />
        <g
          transform="translate(16.5, 11.5) rotate(5 9 9)"
          stroke="var(--brand)"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 2h10.5A1.5 1.5 0 0 1 15 3.5v13H4.5A2 2 0 0 1 2.5 14.5V3.5A1.5 1.5 0 0 1 3 2Z" />
          <path d="M6.2 6.2h5.6" />
          <path d="M6.2 9.8h4" />
        </g>
      </g>

      {/* Upper-right neutral scalloped badge: fountain pen nib */}
      <g transform="translate(248, 22)">
        <path
          d="M25 3c2.5 0 4 2.2 6.2 2.9 2.2.7 4.8-.5 6.5 1.2 1.7 1.7.5 4.3 1.2 6.5.7 2.2 2.9 3.7 2.9 6.2s-2.2 4-2.9 6.2c-.7 2.2.5 4.8-1.2 6.5-1.7 1.7-4.3.5-6.5 1.2-2.2.7-3.7 2.9-6.2 2.9s-4-2.2-6.2-2.9c-2.2-.7-4.8.5-6.5-1.2-1.7-1.7-.5-4.3-1.2-6.5-.7-2.2-2.9-3.7-2.9-6.2s2.2-4 2.9-6.2c.7-2.2-.5-4.8 1.2-6.5 1.7-1.7 4.3-.5 6.5-1.2C21 5.2 22.5 3 25 3Z"
          fill="var(--surface-hover)"
        />
        <g
          transform="translate(16, 10.5) rotate(-8 9 9)"
          stroke="var(--muted-foreground)"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M9 2 14.2 8.8l-2.4 6.2H6.2L3.8 8.8 9 2Z" />
          <path d="M9 2v6.6" />
          <circle
            cx="9"
            cy="10"
            r="1.2"
            fill="var(--muted-foreground)"
            stroke="none"
          />
        </g>
      </g>
    </svg>
  );
}

/**
 * Tilted sparkle-page mark used inline in the hero headline and collapsed bar.
 */
function HeroSparkleDocMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="4" y="4" width="16" height="16" rx="3.5" />
      <path
        d="m12 7.5.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

export function KnowledgeIntroHero({
  collapsed,
  onToggleCollapsed,
  draftCount,
  onSelectKind,
  onOpenDrafts,
}: KnowledgeIntroHeroProps) {
  const { t } = useT("knowledge");

  if (collapsed) {
    return (
      <section
        data-testid="knowledge-intro-hero-collapsed"
        aria-label={t(($) => $.hero.aria_label)}
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-border bg-page-canvas px-3.5 py-2.5"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-label font-semibold text-foreground">
            <HeroSparkleDocMark className="size-4 shrink-0 text-brand" />
            <span>{t(($) => $.hero.collapsed_title)}</span>
          </span>
          <span className="text-caption text-muted-foreground">
            {t(($) => $.hero.collapsed_flow)}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={false}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-surface-border bg-surface px-2.5 text-caption font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>{t(($) => $.hero.expand)}</span>
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      </section>
    );
  }

  const kindShortcuts: ReadonlyArray<{
    kind: KnowledgeDocumentKind;
    label: string;
    hint: string;
    iconToneClass: string;
  }> = [
    {
      kind: "note",
      label: t(($) => $.kind.note),
      hint: t(($) => $.hero.kind_note_hint),
      iconToneClass: "text-foreground",
    },
    {
      kind: "card",
      label: t(($) => $.kind.card),
      hint: t(($) => $.hero.kind_card_hint),
      iconToneClass: "text-brand",
    },
    {
      kind: "memory",
      label: t(($) => $.kind.memory),
      hint: t(($) => $.hero.kind_memory_hint),
      iconToneClass: "text-warning-foreground",
    },
  ];

  const flowSteps = [
    {
      number: "01",
      title: t(($) => $.hero.step_capture_title),
      description: t(($) => $.hero.step_capture_desc),
      Icon: Sparkles,
      chips: [
        { label: t(($) => $.hero.step_capture_chip_chat), mono: false },
        { label: t(($) => $.hero.step_capture_chip_issue_cr), mono: false },
        { label: t(($) => $.hero.step_capture_chip_collab), mono: false },
        { label: t(($) => $.hero.step_capture_chip_markdown), mono: false },
      ],
    },
    {
      number: "02",
      title: t(($) => $.hero.step_curate_title),
      description: t(($) => $.hero.step_curate_desc),
      Icon: GitBranch,
      chips: [
        { label: t(($) => $.hero.step_curate_chip_drafts), mono: false },
        { label: t(($) => $.hero.step_curate_chip_diff), mono: false },
        { label: t(($) => $.hero.step_curate_chip_kinds), mono: false },
        { label: t(($) => $.hero.step_curate_chip_folders), mono: false },
      ],
    },
    {
      number: "03",
      title: t(($) => $.hero.step_invoke_title),
      description: t(($) => $.hero.step_invoke_desc),
      Icon: Bot,
      chips: [
        { label: t(($) => $.hero.step_invoke_chip_mention), mono: false },
        { label: t(($) => $.hero.step_invoke_chip_pointers), mono: false },
        { label: t(($) => $.hero.step_invoke_chip_cli), mono: true },
      ],
    },
  ] as const;

  return (
    <section
      data-testid="knowledge-intro-hero"
      aria-label={t(($) => $.hero.aria_label)}
      className="relative overflow-hidden rounded-2xl border border-surface-border bg-surface shadow-[var(--surface-shadow)]"
      style={{
        backgroundImage:
          "radial-gradient(620px 240px at 92% 18%, color-mix(in oklch, var(--brand) 8%, transparent), transparent 72%)",
      }}
    >
      {/* Top-right collapse toggle */}
      <button
        type="button"
        onClick={onToggleCollapsed}
        aria-expanded={true}
        className="absolute top-3 right-3 z-10 inline-flex h-7 items-center gap-1 rounded-md border border-transparent px-2 text-caption font-medium text-muted-foreground transition-colors hover:border-border hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{t(($) => $.hero.collapse)}</span>
        <ChevronUp className="size-3.5" aria-hidden="true" />
      </button>

      {/* Top Hero Band: Editorial Headline + Kind Chips + Line Illustration */}
      <div className="flex flex-col justify-between gap-5 px-5 pt-6 pb-4 sm:px-6 lg:flex-row lg:items-center">
        <div className="min-w-0 flex-1 space-y-2.5 pr-16 lg:pr-0">
          <h2 className="flex flex-wrap items-center gap-2 text-display-sm font-bold tracking-tight text-foreground">
            <span>{t(($) => $.hero.title_prefix)}</span>
            <span
              aria-hidden="true"
              className="inline-flex size-7.5 shrink-0 -rotate-6 items-center justify-center rounded-lg border border-brand/25 bg-brand/10 text-brand shadow-[var(--surface-shadow)]"
            >
              <HeroSparkleDocMark className="size-4" />
            </span>
            <span className="text-brand">{t(($) => $.hero.title_accent)}</span>
          </h2>

          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-title-sm font-semibold text-foreground">
            <span>{t(($) => $.hero.subtitle)}</span>
            <span className="text-label font-normal text-muted-foreground">
              {t(($) => $.hero.subtitle_detail)}
            </span>
          </p>

          <div
            role="group"
            aria-label={t(($) => $.hero.kinds_aria_label)}
            className="flex flex-wrap items-center gap-2 pt-0.5"
          >
            {kindShortcuts.map((item) => (
              <button
                key={item.kind}
                type="button"
                onClick={() => onSelectKind(item.kind)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-surface-border bg-surface px-2.5 py-1 text-caption transition-colors hover:border-brand/35 hover:bg-brand/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <KnowledgeKindIcon
                  kind={item.kind}
                  className={cn("size-3.5 shrink-0", item.iconToneClass)}
                />
                <span className="font-semibold text-foreground">
                  {item.label}
                </span>
                <span className="text-muted-foreground">{item.hint}</span>
              </button>
            ))}
          </div>
        </div>

        <KnowledgeIntroIllustration className="mt-2 hidden lg:block" />
      </div>

      {/* Middle Band: 3-Stage End-to-End Business Flow */}
      <div className="border-t border-border bg-page-canvas/75 px-4 py-3.5 sm:px-5">
        <div className="grid grid-cols-1 items-stretch gap-2.5 lg:grid-cols-[1fr_auto_1fr_auto_1fr] lg:gap-1.5">
          {flowSteps.map((step, index) => {
            const StepIcon = step.Icon;
            return (
              <div key={step.number} className="contents">
                <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-3.5 transition-colors hover:border-brand/35">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex items-center rounded-md bg-brand/10 px-1.5 py-0.5 font-mono text-micro font-semibold text-brand tabular-nums">
                        {step.number}
                      </span>
                      <h3 className="truncate text-label font-semibold text-foreground">
                        {step.title}
                      </h3>
                    </div>
                    <StepIcon
                      className="size-4 shrink-0 text-brand"
                      aria-hidden="true"
                    />
                  </div>

                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {step.description}
                  </p>

                  <div className="mt-auto flex flex-wrap gap-1 pt-0.5">
                    {step.chips.map((chip) => (
                      <span
                        key={chip.label}
                        className={cn(
                          "inline-flex items-center rounded-md border px-1.5 py-0.5 text-micro font-medium",
                          chip.mono
                            ? "border-brand/25 bg-brand/8 font-mono text-brand"
                            : "border-border bg-page-canvas text-foreground",
                        )}
                      >
                        {chip.label}
                      </span>
                    ))}
                  </div>
                </div>

                {index < flowSteps.length - 1 && (
                  <div
                    aria-hidden="true"
                    className="hidden items-center justify-center px-0.5 text-faint-foreground lg:flex"
                  >
                    <ArrowRight className="size-3.5" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Footnote: Task-Scoped Privacy Isolation + Optional Pending Drafts CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border bg-surface px-5 py-2.5 text-caption text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck
            className="size-3.5 shrink-0 text-success"
            aria-hidden="true"
          />
          <p className="min-w-0">
            <strong className="font-semibold text-foreground">
              {t(($) => $.hero.guard_label)}
            </strong>{" "}
            {t(($) => $.hero.guard_desc)}
          </p>
        </div>

        {draftCount > 0 && (
          <button
            type="button"
            onClick={onOpenDrafts}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-caption font-medium text-brand transition-colors hover:bg-brand/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>
              {t(($) => $.hero.review_drafts, { count: draftCount })}
            </span>
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
