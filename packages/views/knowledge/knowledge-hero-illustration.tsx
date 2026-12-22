"use client";

import { cn } from "@multica/ui/lib/utils";

export interface KnowledgeHeroIllustrationProps {
  className?: string;
}

/**
 * Minimal geometric line illustration for the knowledge base hero.
 * Uses only semantic CSS tokens so light and dark themes stay balanced.
 */
export function KnowledgeHeroIllustration({
  className,
}: KnowledgeHeroIllustrationProps) {
  return (
    <svg
      viewBox="0 0 296 112"
      fill="none"
      aria-hidden="true"
      className={cn("h-28 w-[296px] shrink-0 select-none", className)}
    >
      {/* Left dashed ring with lightbulb */}
      <g transform="translate(10, 22)">
        <circle
          cx="30"
          cy="30"
          r="24"
          fill="var(--page-canvas)"
          stroke="var(--surface-border)"
          strokeWidth="1.4"
          strokeDasharray="4 3.5"
        />
        <g
          transform="translate(20, 19)"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M10 1a6.5 6.5 0 0 0-4.2 11.45c.7.6 1.15 1.48 1.2 2.4V16h6v-1.15c.05-.92.5-1.8 1.2-2.4A6.5 6.5 0 0 0 10 1Z" />
          <path d="M7.5 18.8h5" />
          <path d="M8.5 21.3h3" />
        </g>
      </g>

      {/* Center open book wireframe */}
      <g transform="translate(90, 12)">
        <rect
          x="2"
          y="6"
          width="60"
          height="78"
          rx="4"
          fill="var(--surface)"
          stroke="var(--surface-border)"
          strokeWidth="1.4"
          transform="rotate(-3 32 45)"
        />
        <rect
          x="61"
          y="4"
          width="60"
          height="78"
          rx="4"
          fill="var(--surface)"
          stroke="var(--surface-border)"
          strokeWidth="1.4"
          transform="rotate(-3 91 43)"
        />
        <line
          x1="61"
          y1="8"
          x2="64"
          y2="83"
          stroke="var(--surface-border)"
          strokeWidth="1.2"
        />
        <g transform="rotate(-3 62 45)" fill="var(--border)">
          <rect x="14" y="18" width="18" height="3" rx="1.5" />
          <rect x="14" y="25" width="12" height="3" rx="1.5" />
          <rect x="14" y="38" width="36" height="3" rx="1.5" />
          <rect x="14" y="45" width="36" height="3" rx="1.5" />
          <rect x="14" y="52" width="36" height="3" rx="1.5" />
          <rect x="14" y="59" width="28" height="3" rx="1.5" />
        </g>
        <g transform="rotate(-3 62 45)" fill="var(--border)">
          <rect x="74" y="38" width="36" height="3" rx="1.5" />
          <rect x="74" y="45" width="36" height="3" rx="1.5" />
          <rect x="74" y="52" width="32" height="3" rx="1.5" />
          <rect x="74" y="59" width="22" height="3" rx="1.5" />
        </g>
        <path
          d="M82 72c4-3 7-4 10-1 2 2 5-3 9-2 3 1 5-1 8-2"
          stroke="var(--faint-foreground)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </g>

      {/* Bottom-right cobalt badge with book icon */}
      <g transform="translate(194, 52)">
        <rect
          x="3"
          y="3"
          width="44"
          height="44"
          rx="14"
          fill="color-mix(in oklch, var(--brand) 12%, var(--surface))"
          stroke="color-mix(in oklch, var(--brand) 26%, transparent)"
          strokeWidth="1.2"
          transform="rotate(8 25 25)"
        />
        <g
          transform="translate(16, 16) rotate(4 9 9)"
          stroke="var(--brand)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 2.5h11a1.5 1.5 0 0 1 1.5 1.5v12.5H4.5A2 2 0 0 1 2.5 14.5V4a1.5 1.5 0 0 1 .5-1.5Z" />
          <path d="M6.5 6.5h6" />
          <path d="M6.5 10h4" />
        </g>
      </g>

      {/* Upper-right neutral badge with pen nib icon */}
      <g transform="translate(238, 12)">
        <rect
          x="3"
          y="3"
          width="44"
          height="44"
          rx="14"
          fill="var(--surface-hover)"
          stroke="var(--surface-border)"
          strokeWidth="1.2"
          transform="rotate(-8 25 25)"
        />
        <g
          transform="translate(16, 16)"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M9 2.5 14.5 9l-2.5 6.5h-6L3.5 9 9 2.5Z" />
          <path d="M9 2.5V9" />
          <circle cx="9" cy="10.2" r="1.2" fill="var(--muted-foreground)" stroke="none" />
        </g>
      </g>
    </svg>
  );
}
