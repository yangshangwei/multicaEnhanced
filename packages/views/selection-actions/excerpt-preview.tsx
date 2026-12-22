"use client";

import type { SelectionExcerpt } from "@multica/core/selection-actions";
import { useT } from "../i18n";

/** Render the captured text literally; source Markdown is never executable UI. */
export function SelectionExcerptPreview({ excerpt, sharingWithTask = false }: { excerpt: SelectionExcerpt; sharingWithTask?: boolean }) {
  const { t } = useT("selection-actions");
  return <section className="min-w-0 space-y-2" aria-label={t(($) => $.preview.reference)}>
    <p className="truncate text-caption text-muted-foreground" title={excerpt.label}>{t(($) => $.preview.source)}: {excerpt.label}</p>
    {excerpt.source.kind === "source_code" ? (
      <pre className="max-h-44 overflow-auto rounded-md bg-muted p-3 font-mono text-caption leading-relaxed">
        <code>{excerpt.text}</code>
      </pre>
    ) : (
      <blockquote className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-body">{excerpt.text}</blockquote>
    )}
    {sharingWithTask && excerpt.visibility === "private_chat" && <p className="text-caption text-muted-foreground">{t(($) => $.preview.private_notice)}</p>}
    {sharingWithTask && excerpt.visibility === "collaboration" && <p className="text-caption text-muted-foreground">{t(($) => $.preview.collaboration_notice)}</p>}
  </section>;
}
