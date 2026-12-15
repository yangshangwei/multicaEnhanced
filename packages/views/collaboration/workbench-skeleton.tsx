import type { ReactNode } from "react";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useT } from "../i18n";

// Delay only the placeholder so a fast response can paint immediately.
const reveal = "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150 motion-safe:[animation-delay:120ms] motion-safe:[animation-fill-mode:backwards]";

function WorkbenchLoading({ children }: { children: ReactNode }) {
  const { t } = useT("collaboration");
  return (
    <div role="status" className={reveal}>
      <span className="sr-only">{t(($) => $.page.loading)}</span>
      <Skeleton aria-hidden="true" className="bg-transparent motion-reduce:animate-none">
        {children}
      </Skeleton>
    </div>
  );
}

export function WorkbenchFiltersSkeleton() {
  return (
    <div aria-hidden="true" className={reveal}>
      <Skeleton className="space-y-2.5 bg-transparent motion-reduce:animate-none">
        <div className="flex items-center gap-3 pb-0.5 pointer-coarse:min-h-9">
          <div className="h-6 w-14 rounded-sm bg-foreground/10" />
          <div className="h-3 w-16 rounded-sm bg-foreground/10" />
          <div className="h-3 w-12 rounded-sm bg-foreground/10" />
          <div className="h-3 w-16 rounded-sm bg-foreground/10" />
        </div>
        <div className="flex h-lh items-center text-micro">
          <div className="h-3 w-14 rounded-sm bg-foreground/10" />
        </div>
      </Skeleton>
    </div>
  );
}

export function WorkbenchListSkeleton() {
  return (
    <WorkbenchLoading>
      <div className="space-y-1">
        {["w-5/6", "w-3/5", "w-3/4", "w-2/3"].map(width => (
          <div key={width} className="space-y-1.5 border border-transparent p-2.5 pointer-coarse:py-3">
            <div className="flex h-5 items-center gap-1.5">
              <div className="h-3 w-12 rounded-sm bg-foreground/10" />
              <div className="h-5 w-14 rounded-full bg-foreground/10" />
              <div className="ml-auto h-3 w-10 rounded-sm bg-foreground/10" />
            </div>
            <div className="flex h-5 items-center">
              <div className={`h-3.5 rounded-sm bg-foreground/15 ${width}`} />
            </div>
            <div className="flex h-4 items-center gap-1.5">
              <div className="size-4 rounded-sm bg-foreground/10" />
              <div className="h-3 w-20 rounded-sm bg-foreground/10" />
              <div className="ml-auto h-3 w-14 rounded-sm bg-foreground/10" />
            </div>
          </div>
        ))}
      </div>
    </WorkbenchLoading>
  );
}

export function CollaborationDetailSkeleton() {
  return (
    <WorkbenchLoading>
      <div className="@container mx-auto w-full max-w-4xl space-y-4">
        <div className="space-y-3">
          <div className="flex flex-col gap-4 py-1.5 @xl:h-8 @xl:flex-row @xl:items-center @xl:justify-between">
            <div className="h-5 w-4/5 max-w-sm rounded bg-foreground/15 @xl:w-3/5" />
            <div className="h-3.5 w-16 rounded-sm bg-foreground/10" />
          </div>
          <div className="flex min-h-7 flex-wrap items-center gap-x-5 gap-y-2">
            <div className="h-5 w-16 rounded-full bg-foreground/10" />
            <div className="h-3 w-24 rounded-sm bg-foreground/10" />
            <div className="flex h-7 items-center max-md:basis-full">
              <div className="h-3 w-20 rounded-sm bg-foreground/10" />
            </div>
          </div>
        </div>
        <div className="overflow-hidden rounded-xl border border-surface-border bg-card">
          <div className="space-y-5 px-5 py-5">
            <div className="flex items-center justify-between">
              <div className="h-4 w-28 rounded-sm bg-foreground/15" />
              <div className="h-3 w-16 rounded-sm bg-foreground/10" />
            </div>
            <div className="flex flex-col gap-3 @lg:flex-row">
              {[0, 1, 2].map(step => (
                <div key={step} className="flex flex-1 items-center gap-2 @lg:flex-col">
                  <div className="size-7 rounded-full bg-foreground/10" />
                  <div className="h-3 w-16 rounded-sm bg-foreground/10" />
                  <div className="h-3 w-10 rounded-sm bg-foreground/10" />
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-3 border-t border-border bg-muted/20 px-5 py-4">
            <div className="h-3.5 w-20 rounded-sm bg-foreground/15" />
            <div className="h-3 w-2/3 rounded-sm bg-foreground/10" />
            <div className="h-3 w-1/2 rounded-sm bg-foreground/10" />
          </div>
        </div>
        <div className="max-w-[75ch] space-y-3 pt-4">
          <div className="h-4 w-20 rounded-sm bg-foreground/15" />
          <div className="h-3 w-full rounded-sm bg-foreground/10" />
          <div className="h-3 w-5/6 rounded-sm bg-foreground/10" />
          <div className="h-3 w-1/2 rounded-sm bg-foreground/10" />
        </div>
      </div>
    </WorkbenchLoading>
  );
}
