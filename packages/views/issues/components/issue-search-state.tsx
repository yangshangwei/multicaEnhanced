"use client";

import { AlertCircle, Search } from "lucide-react";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { PAGE_GUTTER } from "../../layout/page-header";

export function IssueSearchSummary({ query, total, pending }: {
  query: string;
  total?: number;
  pending: boolean;
}) {
  const { t } = useT("issues");
  if (!query.trim()) return null;

  return (
    <div role="status" aria-live="polite" className={cn("flex min-h-9 shrink-0 items-center gap-2 pb-2 text-caption text-muted-foreground", PAGE_GUTTER)}>
      <span className="font-medium text-foreground">
        {pending ? t(($) => $.search.searching) : total === undefined
          ? t(($) => $.search.unavailable)
          : t(($) => $.search.results, { count: total })}
      </span>
      <span aria-hidden="true">·</span>
      <span>{t(($) => $.search.fields)}</span>
    </div>
  );
}

export function IssueSearchEmpty({ onClear }: { onClear: () => void }) {
  const { t } = useT("issues");
  return (
    <div className="flex min-h-64 flex-1 flex-col items-center justify-center gap-3 px-4 pb-12 text-center">
      <div className="mb-1 rounded-xl bg-muted p-3 text-faint-foreground"><Search className="size-6" aria-hidden="true" /></div>
      <h2 className="text-title-sm font-medium">{t(($) => $.search.empty_title)}</h2>
      <p className="text-caption text-muted-foreground">{t(($) => $.search.empty_hint)}</p>
      <Button type="button" variant="outline" size="sm" className="mt-2 max-md:min-h-11 pointer-coarse:min-h-11" onClick={onClear}>
        {t(($) => $.table.search_clear)}
      </Button>
    </div>
  );
}

export function IssueSearchError({ onRetry }: { onRetry: () => void }) {
  const { t } = useT("issues");
  return (
    <div role="alert" className="flex min-h-64 flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
      <AlertCircle className="size-8 text-destructive" aria-hidden="true" />
      <p className="text-body text-muted-foreground">{t(($) => $.search.unavailable)}</p>
      <Button type="button" variant="outline" size="sm" className="max-md:min-h-11 pointer-coarse:min-h-11" onClick={onRetry}>
        {t(($) => $.search.retry)}
      </Button>
    </div>
  );
}
