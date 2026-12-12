"use client";

import { useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowRight, ChevronDown, FileCheck2, PenLine, RefreshCw, ScanText, Square, TextAlignStart, Undo2 } from "lucide-react";
import type { PrepareIssueDraftResponse } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useIsBelow } from "@multica/ui/hooks/use-mobile";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AIAssistWaitStatus } from "./ai-assist-waiting";
import { DraftSignalWave } from "./draft-signal-wave";

interface IssueDraftReviewProps {
  source: { title?: string; text: string };
  draft: PrepareIssueDraftResponse | null;
  streamingDraft?: PrepareIssueDraftResponse | null;
  interruptedPreview?: PrepareIssueDraftResponse | null;
  providerLabel?: string | null;
  mode: "agent" | "manual";
  pending: boolean;
  error: string | null;
  disabled: boolean;
  onChange: (draft: PrepareIssueDraftResponse) => void;
  onRetry: () => void;
  onCancel: () => void;
  onSwitchService?: () => void;
  onSwitchMode?: () => void;
  actor?: ReactNode;
  children?: ReactNode;
}

// Split at quote boundaries so overlapping criteria share the same source text.
function sourceParts(text: string, criteria: PrepareIssueDraftResponse["criteria"]) {
  const bounds = new Set([0, text.length]);
  const ranges = criteria.flatMap(({ source }, index) => {
    const start = text.indexOf(source);
    if (!source || start < 0) return [];
    const end = start + source.length;
    bounds.add(start);
    bounds.add(end);
    return [{ start, end, index }];
  });
  const offsets = [...bounds].sort((a, b) => a - b);
  return offsets.slice(0, -1).map((offset, i) => ({
    offset,
    text: text.slice(offset, offsets[i + 1]),
    matches: ranges.filter(({ start, end }) => start <= offset && offset < end).map(({ index }) => index),
  }));
}

const touchTarget = "max-sm:min-h-11 pointer-coarse:min-h-11";
const linkStyle = "rounded-sm text-left break-words focus-visible:outline-2 focus-visible:outline-ring motion-safe:transition-colors data-[highlighted=true]:bg-[var(--draft-tint)]";

export function IssueDraftReview({
  source, draft, streamingDraft = null, interruptedPreview = null, providerLabel = null, mode, pending, error, disabled, onChange, onRetry, onCancel, onSwitchService, onSwitchMode, actor, children,
}: IssueDraftReviewProps) {
  const { t } = useT("modals");
  const compact = useIsBelow(640);
  const sourceId = useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<number[]>([]);
  const sourcePane = useRef<HTMLDivElement>(null);
  const criteriaPane = useRef<HTMLDivElement>(null);
  const manual = mode === "manual";
  const current = pending ? null : draft;
  const previewCriteria = pending ? (streamingDraft?.criteria ?? []) : (current?.criteria ?? interruptedPreview?.criteria ?? []);
  const parts = sourceParts(source.text, previewCriteria);
  const sourceLabel = t(($) => $.create_issue.draft_review.source);

  function link(indices: number[], target: "source" | "criterion") {
    const activate = () => setHighlight(indices);
    const clear = () => setHighlight([]);
    return {
      "data-highlighted": indices.some((i) => highlight.includes(i)),
      onMouseEnter: activate,
      onMouseLeave: (event: MouseEvent<HTMLButtonElement>) => {
        if (!event.currentTarget.matches(":focus")) clear();
      },
      onFocus: activate,
      onBlur: clear,
      onClick: () => {
        activate();
        if (target === "source") setOpen(true);
        const pane = target === "source" ? sourcePane : criteriaPane;
        requestAnimationFrame(() => {
          pane.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
        });
      },
    };
  }

  return (
    <div
      data-testid="issue-draft-review"
      className="relative grid min-h-0 w-full flex-1 grid-cols-1 content-start overflow-y-auto max-sm:auto-rows-max overscroll-contain border-t [--draft-accent:color-mix(in_oklab,var(--success)_54%,var(--brand))] [--draft-tint:color-mix(in_oklab,var(--draft-accent)_25%,var(--background))] sm:grid-cols-[minmax(0,3fr)_minmax(0,5fr)] sm:grid-rows-[minmax(0,1fr)] sm:overflow-hidden"
    >
      <aside className="relative flex min-w-0 flex-wrap items-center justify-between gap-x-2 border-b bg-[color-mix(in_oklab,var(--draft-accent)_6%,var(--background))] px-4 py-2 sm:min-h-0 sm:flex-col sm:flex-nowrap sm:items-stretch sm:border-r sm:border-b-0 sm:px-4 sm:py-3 md:px-6 md:py-5">
        <div className="flex shrink-0 items-center gap-2 text-label font-medium">
          {compact ? (
            <Button type="button" variant="ghost" size="sm" className="-ml-2 min-h-11" aria-expanded={open} aria-controls={sourceId} onClick={() => setOpen(!open)}>
              <TextAlignStart aria-hidden />{sourceLabel}
              <ChevronDown aria-hidden className={cn("motion-safe:transition-transform", open && "rotate-180")} />
            </Button>
          ) : (
            <h3 className="flex min-h-7 items-center gap-2"><TextAlignStart aria-hidden className="size-4" />{sourceLabel}</h3>
          )}
        </div>
        <div
          ref={sourcePane}
          id={sourceId}
          hidden={compact && !open}
          className="min-h-0 overflow-y-auto px-1 py-2 text-body leading-7 text-pretty [overflow-wrap:anywhere] max-sm:order-last max-sm:max-h-[40dvh] max-sm:w-full sm:-mx-1 sm:flex-1 sm:py-3"
        >
          {source.title && <p className="mb-2 font-semibold">{source.title}</p>}
          <div data-testid="draft-source-text" className="whitespace-pre-wrap">
            {parts.map((part) => part.matches.length ? (
              <button
                key={part.offset}
                type="button"
                {...link(part.matches, "criterion")}
                className={cn(linkStyle, "inline max-w-full cursor-pointer bg-[color-mix(in_oklab,var(--draft-accent)_13%,var(--background))] whitespace-pre-wrap [overflow-wrap:anywhere] data-[highlighted=true]:underline")}
              >
                {part.text}
              </button>
            ) : part.text)}
          </div>
        </div>
        <DraftSignalWave className="pointer-events-none -mx-6 hidden h-24 min-h-0 w-[calc(100%+3rem)] shrink text-[var(--draft-accent)] md:[@media(min-height:600px)]:block" />
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-2 sm:shrink-0 sm:pt-2 sm:[@media(max-height:479px)]:gap-1">
          {actor && <div className="min-w-0 max-w-full">{actor}</div>}
          {current && !error && (
            <Button type="button" variant="ghost" size="sm" className={cn("ml-auto text-caption", touchTarget)} disabled={disabled} onClick={onRetry}>
              <RefreshCw aria-hidden />{t(($) => $.create_issue.draft_review.regenerate)}
            </Button>
          )}
        </div>
        <span aria-hidden className="pointer-events-none absolute top-1/2 right-0 hidden size-8 translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border bg-background text-[var(--draft-accent)] shadow-sm sm:flex">
          {manual ? <PenLine className="size-4" /> : <ArrowRight className="size-4" />}
        </span>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-col px-4 py-3 sm:pr-4 sm:pl-6 md:py-5 md:pr-6 md:pl-7">
        <div className="px-1 pb-2 [overflow-wrap:anywhere] sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:overscroll-contain">
          <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-label font-semibold">
              {manual ? <PenLine aria-hidden className="size-4 text-[var(--draft-accent)]" /> : <FileCheck2 aria-hidden className="size-4 text-[var(--draft-accent)]" />}
              {manual ? t(($) => $.create_issue.draft_review.manual) : t(($) => $.create_issue.draft_review.preview)}
            </h3>
            {onSwitchMode && current && (
              <Button type="button" variant="outline" size="sm" className={touchTarget} disabled={disabled} onClick={onSwitchMode}>
                {manual ? <Undo2 aria-hidden /> : <PenLine aria-hidden />}
                {manual ? t(($) => $.create_issue.draft_review.back_to_agent) : t(($) => $.create_issue.draft_review.take_over)}
              </Button>
            )}
          </div>
          {pending ? (
            <div aria-busy="true" className="space-y-4">
              <AIAssistWaitStatus
                pending={pending}
                label={t(($) => $.create_issue.draft_review.preparing)}
                providerLabel={providerLabel}
                onCancel={onCancel}
                onSwitchService={onSwitchService}
                onReturnManual={onCancel}
                showInlineCancel
                className="py-2"
              />
              {streamingDraft && (streamingDraft.title || streamingDraft.description || streamingDraft.criteria.length > 0) && (
                <div data-testid="draft-streaming-preview" className="space-y-3">
                  {streamingDraft.title && <h4 className="text-title leading-snug font-semibold">{streamingDraft.title}</h4>}
                  {streamingDraft.description && (
                    <p className="text-body leading-relaxed whitespace-pre-wrap text-muted-foreground">{streamingDraft.description}</p>
                  )}
                  {streamingDraft.criteria.length > 0 && (
                    <div ref={criteriaPane} className="pt-2">
                      <h4 className="mb-2 text-label font-medium text-muted-foreground">{t(($) => $.create_issue.draft_review.criteria)}</h4>
                      <ul className="space-y-1">
                        {streamingDraft.criteria.map((item, i) => (
                          <li key={i} className="flex min-w-0 items-start gap-2">
                            <button type="button" className={cn(linkStyle, touchTarget, "flex max-w-full cursor-pointer items-start gap-2 px-1 py-1 text-body leading-relaxed")} {...link([i], "source")}>
                              <Square aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
                              <span className="min-w-0 whitespace-pre-wrap">{item.text}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : error && (
            <div className="mb-3 space-y-3">
              {interruptedPreview && (interruptedPreview.title || interruptedPreview.description || interruptedPreview.criteria.length > 0) && (
                <div data-testid="draft-interrupted-preview" className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                  {interruptedPreview.title && <h4 className="text-title leading-snug font-semibold">{interruptedPreview.title}</h4>}
                  {interruptedPreview.description && (
                    <p className="text-body leading-relaxed whitespace-pre-wrap text-muted-foreground">{interruptedPreview.description}</p>
                  )}
                  {interruptedPreview.criteria.length > 0 && (
                    <ul className="space-y-1 pt-1">
                      {interruptedPreview.criteria.map((item, i) => (
                        <li key={i} className="flex min-w-0 items-start gap-2 text-body text-muted-foreground">
                          <Square aria-hidden className="mt-1 size-3.5 shrink-0" />
                          <span className="min-w-0 whitespace-pre-wrap">{item.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-body text-destructive-foreground">{error}</p>
                <Button type="button" variant="outline" size="sm" className={touchTarget} disabled={disabled} onClick={onRetry}>
                  {interruptedPreview ? t(($) => $.create_issue.ai_wait.retry_current) : t(($) => $.create_issue.ai_optimize.retry)}
                </Button>
                {onSwitchService && (
                  <Button type="button" variant="outline" size="sm" className={touchTarget} disabled={disabled} onClick={onSwitchService}>
                    {t(($) => $.create_issue.ai_wait.switch_and_retry)}
                  </Button>
                )}
                {interruptedPreview && (
                  <Button type="button" variant="ghost" size="sm" className={touchTarget} onClick={onCancel}>
                    {t(($) => $.create_issue.ai_wait.return_manual)}
                  </Button>
                )}
              </div>
            </div>
          )}
          {current && (manual ? (
            <div className="space-y-3">
              <Input
                data-testid="draft-title"
                className={cn("h-10 font-semibold sm:text-title", touchTarget)}
                aria-label={t(($) => $.create_issue.draft_review.title)}
                required
                disabled={disabled}
                value={current.title}
                placeholder={t(($) => $.create_issue.title_placeholder)}
                onChange={(event) => onChange({ ...current, title: event.target.value })}
              />
              <Textarea
                aria-label={t(($) => $.create_issue.draft_review.description)}
                className="max-h-60 min-h-16 resize-y leading-relaxed"
                disabled={disabled}
                value={current.description}
                placeholder={t(($) => $.create_issue.description_placeholder)}
                onChange={(event) => onChange({ ...current, description: event.target.value })}
              />
            </div>
          ) : (
            <>
              <h4 className="text-title leading-snug font-semibold">{current.title}</h4>
              <p className="mt-2 text-body leading-relaxed whitespace-pre-wrap text-muted-foreground">{current.description}</p>
            </>
          ))}
          {current && current.criteria.length > 0 && (
            <div ref={criteriaPane} className="mt-5">
              <h4 className="mb-2 text-label font-medium text-muted-foreground">{t(($) => $.create_issue.draft_review.criteria)}</h4>
              <ul className="space-y-1">
                {current.criteria.map((item, i) => (
                  <li key={i} className="flex min-w-0 items-start gap-2">
                    {manual ? (
                      <>
                        <Button
                          type="button" variant="ghost" size="icon" className={cn(linkStyle, "max-sm:size-11 pointer-coarse:size-11")}
                          aria-label={t(($) => $.create_issue.draft_review.show_source, { number: i + 1 })}
                          {...link([i], "source")}
                        >
                          <ScanText aria-hidden />
                        </Button>
                        <Textarea
                          rows={1}
                          className={cn("min-h-8 resize-none py-1 leading-relaxed", touchTarget, highlight.includes(i) && "border-[var(--draft-accent)]")}
                          aria-label={t(($) => $.create_issue.draft_review.criterion, { number: i + 1 })}
                          disabled={disabled}
                          value={item.text}
                          onChange={(event) => onChange({
                            ...current,
                            criteria: current.criteria.map((entry, index) => index === i ? { ...entry, text: event.target.value } : entry),
                          })}
                        />
                      </>
                    ) : (
                      <button type="button" className={cn(linkStyle, touchTarget, "flex max-w-full cursor-pointer items-start gap-2 px-1 py-1 text-body leading-relaxed")} {...link([i], "source")}>
                        <Square aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 whitespace-pre-wrap">{item.text}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {children}
      </section>
    </div>
  );
}
