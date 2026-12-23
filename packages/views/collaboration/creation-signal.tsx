import { ArrowRight } from "lucide-react";
import { memo, useId } from "react";

// Sample a restrained single-hue bundle once. Both ends converge on the workspace and recipient.
const STRAND_OFFSETS = [-1, -0.35, 0.35, 1] as const;

const strands = STRAND_OFFSETS.map((offset, index) => {
  const points = Array.from({ length: 27 }, (_, step) => {
    const t = step / 26;
    const envelope = Math.sin(Math.PI * t);
    const wave = offset * 13 + Math.sin(t * Math.PI * 2 + offset * 1.35) * 4;
    return 44 + envelope * wave;
  });
  // Each quadratic segment goes through the midpoint between adjacent samples.
  const segments = points.slice(1, -1).map((y, i) => {
    const x = 6 + (i + 1) * (508 / 26);
    const nextX = 6 + (i + 2) * (508 / 26);
    const midpointX = (x + nextX) / 2;
    const midpointY = (y + points[i + 2]!) / 2;
    return `Q${x.toFixed(1)} ${y.toFixed(1)} ${midpointX.toFixed(1)} ${midpointY.toFixed(1)}`;
  });
  return {
    d: `M6 44${segments.join("")}L514 44`,
    emphasized: index === 1 || index === 2,
  };
});

export const CollaborationCreationSignal = memo(function CollaborationCreationSignal() {
  const id = useId();
  const stroke = `url(#${id})`;
  return (
    <div aria-hidden="true" className="pointer-events-none relative flex h-full min-w-0 flex-1 items-center justify-center">
      <svg className="absolute inset-0 size-full" viewBox="0 0 520 88" preserveAspectRatio="none" fill="none">
        <defs>
          <linearGradient id={id} x1="6" x2="514" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--fiber-start)" />
            <stop offset=".55" stopColor="var(--fiber-mid)" />
            <stop offset="1" stopColor="var(--fiber-end)" />
          </linearGradient>
        </defs>
        <g stroke={stroke}>
          {strands.map((strand) => (
            <path
              key={strand.d}
              d={strand.d}
              strokeWidth={strand.emphasized ? 1.15 : 0.85}
              opacity={strand.emphasized ? 0.62 : 0.34}
            />
          ))}
          <path d="M6 44H514" opacity=".32" strokeDasharray="3 5" />
          <g className="motion-reduce:hidden" strokeLinecap="round" strokeWidth="1.75" strokeDasharray="5 595" opacity=".75">
            <path d={strands[1]!.d}>
              <animate attributeName="stroke-dashoffset" from="0" to="-600" dur="5.5s" repeatCount="indefinite" />
            </path>
          </g>
        </g>
        <circle cx="6" cy="44" r="2.5" fill="var(--fiber-start)" />
        <circle cx="514" cy="44" r="2.5" fill="var(--fiber-end)" />
      </svg>
      <span className="relative grid size-6 shrink-0 place-items-center rounded-full border border-brand/25 bg-surface text-brand shadow-[var(--surface-shadow)] sm:size-7">
        <ArrowRight className="size-3.5" />
      </span>
    </div>
  );
});
