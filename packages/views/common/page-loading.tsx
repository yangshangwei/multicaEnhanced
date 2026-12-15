"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { isDesktopShell } from "../platform/local-directory";

interface PageLoadingProps {
  /** Keep the existing Web presentation, including any navigation controls. */
  children?: ReactNode;
  label?: string;
  className?: string;
  compact?: boolean;
  /** Native settings screens already know their platform. */
  desktop?: boolean;
}

export function PageLoading({ children, desktop = isDesktopShell(), ...props }: PageLoadingProps) {
  return desktop ? <DesktopLoading {...props} /> : <>{children}</>;
}

function DesktopLoading({ compact, label, className }: PageLoadingProps) {
  const { t } = useT("common");
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // A cache hit or quick navigation cancels the indicator, never the data render.
    const timer = window.setTimeout(() => setVisible(true), 120);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) return null;
  return (
    <span
      role="status"
      data-slot="page-loading"
      data-compact={compact || undefined}
      className={cn(
        "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150",
        compact
          ? "inline-flex shrink-0 items-center align-middle"
          : "flex h-full min-h-36 w-full flex-1 flex-col items-center justify-center gap-3 px-4 py-6 text-center text-body font-medium text-foreground",
        className,
      )}
    >
      {/* Desktop skins apply a badge shadow to mark wrappers; the ring frame stays unboxed. */}
      <span aria-hidden="true" className={cn("relative grid shrink-0 place-items-center shadow-none!", compact ? "size-4" : "size-14")}>
        <span className="absolute inset-0 rounded-full border-2 border-border" />
        <span className="absolute inset-0 rounded-full border-2 border-transparent border-r-brand border-t-brand motion-safe:animate-spin motion-safe:[animation-duration:1.1s]" />
        {!compact && <MulticaIcon noSpin className="size-7 rounded-lg bg-primary p-1 text-primary-foreground" />}
      </span>
      <span className={compact ? "sr-only" : "max-w-full [overflow-wrap:anywhere]"}>{label ?? t(($) => $.loading)}</span>
    </span>
  );
}
