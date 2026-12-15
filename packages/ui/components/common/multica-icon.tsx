import { useState, useEffect } from "react";
import { cn } from "../../lib/utils";

interface MulticaIconProps extends React.ComponentProps<"span"> {
  /**
   * If true, play a one-time entrance spin animation.
   */
  animate?: boolean;
  /**
   * If true, disable hover spin animation.
   */
  noSpin?: boolean;
  /**
   * If true, show a border around the icon.
   */
  bordered?: boolean;
  /**
   * Size of the bordered icon: "sm" (default), "md", "lg"
   */
  size?: "sm" | "md" | "lg";
}

const borderedSizes = {
  sm: { wrapper: "p-1.5", icon: "size-3.5" },
  md: { wrapper: "p-2", icon: "size-4" },
  lg: { wrapper: "p-2.5", icon: "size-5" },
};

/**
 * Monolith M+ geometric brand mark for Multica Enhanced.
 * Main M uses currentColor to adapt to light/dark themes and desktop skins,
 * paired with a warm molten-orange "+" accent (#F97316).
 */
function MulticaMarkSvg({ className }: { className?: string }) {
  return (
    <svg
      data-slot="multica-mark"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn("block size-full", className)}
      aria-hidden="true"
    >
      <path
        data-slot="multica-m"
        d="M10 53V13H20L32 30.5L38.2 22L44 29.6L32 46.2L19.5 29V53H10Z"
        fill="currentColor"
      />
      <rect data-slot="multica-m" x="44.5" y="32" width="9.5" height="21" fill="currentColor" />
      <path
        data-slot="multica-accent"
        d="M46.75 10.5H51.75V16H57.25V21H51.75V26.5H46.75V21H41.25V16H46.75V10.5Z"
        fill="#F97316"
      />
    </svg>
  );
}

export function MulticaIcon({
  className,
  animate = false,
  noSpin = false,
  bordered = false,
  size = "sm",
  ...props
}: MulticaIconProps) {
  const [entranceDone, setEntranceDone] = useState(!animate);

  useEffect(() => {
    if (!animate) return;
    const timer = setTimeout(() => setEntranceDone(true), 600);
    return () => clearTimeout(timer);
  }, [animate]);

  if (bordered) {
    const sizeConfig = borderedSizes[size];
    return (
      <span
        className={cn(
          "inline-flex items-center justify-center border border-border rounded-md",
          sizeConfig.wrapper,
          className
        )}
        aria-hidden="true"
        {...props}
      >
        <span
          className={cn(
            "block",
            sizeConfig.icon,
            !entranceDone && "animate-entrance-spin",
            entranceDone && !noSpin && "hover:animate-spin"
          )}
        >
          <MulticaMarkSvg />
        </span>
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-block size-[1em]",
        !entranceDone && "animate-entrance-spin",
        entranceDone && !noSpin && "hover:animate-spin",
        className
      )}
      aria-hidden="true"
      {...props}
    >
      <MulticaMarkSvg />
    </span>
  );
}
