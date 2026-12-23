import { ArrowRight } from "lucide-react";
import { memo, useId } from "react";

// Sample the strands once. Both ends converge on the workspace and recipient.
const strands = Array.from({ length: 32 }, (_, index) => {
  const phase = index / 31;
  const points = Array.from({ length: 27 }, (_, step) => {
    const t = step / 26;
    const wave = 19 * Math.sin(t * Math.PI * 3.24 + phase * 3.65 - 1.1)
      + 10 * Math.cos(t * Math.PI * 4.4 - phase * 4.85) + 13 * (phase - 0.5);
    return 66 + Math.sin(Math.PI * t) * wave;
  });
  // Each quadratic segment goes through the midpoint between adjacent samples.
  const segments = points.slice(1, -1).map((y, i) => {
    const x = (i + 1) * 20;
    const midpoint = (y + points[i + 2]!) / 2;
    return `Q${x} ${y.toFixed(1)} ${x + 10} ${midpoint.toFixed(1)}`;
  });
  return `M0 66${segments.join("")}L520 66`;
});

export const CollaborationCreationSignal = memo(function CollaborationCreationSignal() {
  const id = useId();
  const stroke = `url(#${id})`;
  return (
    <div aria-hidden="true" className="pointer-events-none relative flex h-full min-w-0 flex-1 items-center justify-center">
      <svg className="absolute inset-0 size-full" viewBox="0 0 520 132" preserveAspectRatio="none" fill="none">
        <defs>
          <linearGradient id={id} x1="0" x2="520" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--fiber-start)" />
            <stop offset=".36" stopColor="var(--fiber-cyan)" />
            <stop offset=".63" stopColor="var(--fiber-blue)" />
            <stop offset=".86" stopColor="var(--fiber-purple)" />
            <stop offset="1" stopColor="var(--fiber-end)" />
          </linearGradient>
        </defs>
        <g stroke={stroke}>
          {strands.map((d, index) => (
            <path key={d} d={d} strokeWidth={index % 7 === 0 ? 1.3 : 0.8} opacity={index % 3 === 0 ? 0.56 : 0.33} />
          ))}
          <path d="M1 66H519" opacity=".45" strokeDasharray="2 5" />
          <g className="motion-reduce:hidden" strokeLinecap="round" strokeWidth="2" strokeDasharray="4 596">
            {[strands[4], strands[24]].map((d, index) => (
              <path key={d} d={d}>
                <animate attributeName="stroke-dashoffset" from="0" to="-600" dur="5s" begin={`${index * -2.5}s`} repeatCount="indefinite" />
              </path>
            ))}
          </g>
        </g>
        <circle cx="3" cy="66" r="2.7" fill={stroke} />
        <circle cx="517" cy="66" r="2.7" fill={stroke} />
      </svg>
      <span className="relative grid size-6 shrink-0 place-items-center rounded-full border border-info/60 bg-surface-raised text-foreground sm:size-8">
        <ArrowRight className="size-3.5 sm:size-4" />
      </span>
    </div>
  );
});
