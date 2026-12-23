"use client";

import type { ComponentProps, HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import type { ShortcutChord } from "@multica/core/shortcuts";
import type { SourceContextPreview } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Switch } from "@multica/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { FileUploadButton } from "@multica/ui/components/common/file-upload-button";
import { cn } from "@multica/ui/lib/utils";
import { FileDropOverlay } from "../editor";
import { ShortcutKeycaps } from "../common/shortcut-keycaps";
import { SourceContextPreviewCard } from "./source-context-preview";

// ---------------------------------------------------------------------------
// Source-context preview helpers shared by ManualCreatePanel & AgentCreatePanel
// ---------------------------------------------------------------------------

export interface IssueComposerSourceContextData {
  anchorCommentId: string | null;
  preview: SourceContextPreview | undefined;
  loading: boolean;
  failed: boolean;
  error: unknown;
  refetch: (() => Promise<unknown>) | undefined;
  expanded: boolean | undefined;
  onExpandedChange: ((expanded: boolean) => void) | undefined;
}

export function extractSourceContextData(
  data?: Record<string, unknown> | null,
): IssueComposerSourceContextData {
  return {
    anchorCommentId:
      typeof data?.anchor_comment_id === "string" ? data.anchor_comment_id : null,
    preview: data?.source_context_preview as SourceContextPreview | undefined,
    loading: data?.source_context_loading === true,
    failed: data?.source_context_failed === true,
    error: data?.source_context_error,
    refetch: data?.source_context_refetch as (() => Promise<unknown>) | undefined,
    expanded:
      typeof data?.source_context_expanded === "boolean"
        ? data.source_context_expanded
        : undefined,
    onExpandedChange: data?.source_context_on_expanded_change as
      | ((expanded: boolean) => void)
      | undefined,
  };
}

export function IssueComposerSourceContext({
  source,
}: {
  source: IssueComposerSourceContextData;
}) {
  if (!source.anchorCommentId) return null;
  return (
    <SourceContextPreviewCard
      preview={source.preview}
      loading={source.loading}
      failed={source.failed}
      error={source.error}
      onRetry={
        source.refetch
          ? () => {
              void source.refetch?.();
            }
          : undefined
      }
      constrainToParent
      expanded={source.expanded}
      onExpandedChange={source.onExpandedChange}
    />
  );
}

// ---------------------------------------------------------------------------
// IssueComposerDropZone — standardized editor + drag/drop overlay container
// ---------------------------------------------------------------------------

export interface IssueComposerDropZoneProps {
  dropZoneProps: HTMLAttributes<HTMLDivElement>;
  isDragOver: boolean;
  containerRef?: Ref<HTMLDivElement>;
  contentRef?: Ref<HTMLDivElement>;
  labelId: string;
  label: string;
  required?: boolean;
  header?: ReactNode;
  assist?: ReactNode;
  className?: string;
  labelClassName?: string;
  contentClassName?: string;
  children: ReactNode;
}

export function IssueComposerDropZone({
  dropZoneProps,
  isDragOver,
  containerRef,
  contentRef,
  labelId,
  label,
  required = false,
  header,
  assist,
  className,
  labelClassName,
  contentClassName,
  children,
}: IssueComposerDropZoneProps) {
  return (
    <div
      ref={containerRef}
      {...dropZoneProps}
      className={cn("relative flex flex-col px-5", className)}
    >
      {header}
      <p
        id={labelId}
        className={cn(
          "text-label font-medium text-muted-foreground",
          required && "flex items-baseline gap-0.5",
          labelClassName,
        )}
      >
        {label}
        {required ? (
          <span aria-hidden className="text-destructive">
            *
          </span>
        ) : null}
      </p>
      <div
        ref={contentRef}
        className={cn("flex flex-auto shrink-0 flex-col [&>div]:min-h-0", contentClassName)}
      >
        {children}
      </div>
      {assist}
      {isDragOver && <FileDropOverlay />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// IssueComposerToolbar — standardized wrapping property-pill row
// ---------------------------------------------------------------------------

export interface IssueComposerToolbarProps {
  ariaLabel?: string;
  reviewing?: boolean;
  className?: string;
  children: ReactNode;
}

export function IssueComposerToolbar({
  ariaLabel,
  reviewing = false,
  className,
  children,
}: IssueComposerToolbarProps) {
  return (
    <div
      role={ariaLabel ? "group" : undefined}
      aria-label={ariaLabel}
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-1.5 px-3 pb-2.5 sm:px-5 [&_button]:max-sm:min-h-11 [&_button]:max-sm:min-w-11 [&_button]:pointer-coarse:min-h-11 [&_button]:pointer-coarse:min-w-11 [&_button]:focus-visible:outline-none [&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-ring [&_button]:focus-visible:ring-inset",
        reviewing &&
          "relative sm:max-md:flex-nowrap sm:max-md:overflow-x-auto sm:max-md:[&>*]:shrink-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// IssueComposerSubmitButton — standardized submit button + shortcut keycaps
// ---------------------------------------------------------------------------

export interface IssueComposerSubmitButtonProps
  extends Omit<ComponentProps<typeof Button>, "children" | "size"> {
  /** Primary action label shown when ready (paired with decorative shortcut keycaps). */
  label: ReactNode;
  /** Transient status content (submitting / uploading / sent) that replaces label + keycaps. */
  statusContent?: ReactNode;
  /** Keyboard shortcut chord for the decorative keycap hint (hidden on max-sm). */
  shortcut?: ShortcutChord | null;
}

export function IssueComposerSubmitButton({
  label,
  statusContent,
  shortcut,
  className,
  ...buttonProps
}: IssueComposerSubmitButtonProps) {
  return (
    <Button
      size="sm"
      {...buttonProps}
      // The Button base only dims/blocks on native `disabled`, so aria-disabled
      // stays focusable and hoverable (deliberately no `pointer-events-none`)
      // to expose its explanatory tooltip and focus-routing click handler.
      className={cn(
        "justify-self-end sm:min-h-9 sm:px-3 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:active:translate-y-0 max-sm:min-h-11 pointer-coarse:min-h-11",
        className,
      )}
    >
      {statusContent ?? (
        <>
          {label}
          {/* Decorative: the accessible name stays the action label without the
              keycap text. Hidden on phones where the footer row is tightest. */}
          {shortcut ? (
            <ShortcutKeycaps
              shortcut={shortcut}
              decorative
              className="ml-1 max-sm:hidden"
              keyClassName="border-background/30 bg-background/15 text-primary-foreground shadow-none"
            />
          ) : null}
        </>
      )}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// IssueComposerFooter — standardized footer bar shared by Manual & Agent modes
// ---------------------------------------------------------------------------

export interface IssueComposerFooterKeepOpen {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
}

export interface IssueComposerFooterProps {
  reviewing?: boolean;
  /** Leading notice rendered instead of FileUploadButton during draft review. */
  reviewLeading?: ReactNode;
  /** File upload handler; renders FileUploadButton when not reviewing. */
  onUploadSelect?: (file: File) => void;
  /** Optional status indicator rendered beside the upload/review leading slot. */
  statusSlot?: ReactNode;
  /**
   * Accessible blocker reason rendered outside the submit button so it never
   * joins the button's accessible name while remaining available via aria-describedby.
   */
  srOnlyReason?: string | null;
  srOnlyReasonId?: string;
  /** Optional "Create another" switch (omitted for selection submissions). */
  keepOpen?: IssueComposerFooterKeepOpen;
  /** Optional secondary action rendered before the submit control. */
  secondaryAction?: ReactNode;
  /** Optional tooltip shown above the submit control (e.g. missing title or blocker). */
  submitTooltip?: ReactNode;
  /** Submit control rendered directly inside the footer row (via TooltipTrigger). */
  submitButton: ReactElement;
}

export function IssueComposerFooter({
  reviewing = false,
  reviewLeading,
  onUploadSelect,
  statusSlot,
  srOnlyReason,
  srOnlyReasonId,
  keepOpen,
  secondaryAction,
  submitTooltip,
  submitButton,
}: IssueComposerFooterProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-3 py-2 sm:px-5 sm:py-3">
      <div
        className={cn(
          "mr-auto flex min-h-7 min-w-0 items-center gap-2",
          reviewing && reviewLeading && "max-sm:basis-full sm:flex-1",
        )}
      >
        {reviewing ? (
          (reviewLeading ?? null)
        ) : onUploadSelect ? (
          <FileUploadButton
            size="sm"
            className="max-sm:size-11 pointer-coarse:size-11"
            multiple
            onSelect={onUploadSelect}
          />
        ) : null}
        {statusSlot}
        {srOnlyReason ? (
          <span id={srOnlyReasonId} className="sr-only">
            {srOnlyReason}
          </span>
        ) : null}
      </div>
      {keepOpen ? (
        <label className="flex min-h-7 shrink-0 items-center gap-1.5 text-caption text-muted-foreground cursor-pointer select-none max-sm:min-h-11 pointer-coarse:min-h-11">
          <Switch
            size="sm"
            checked={keepOpen.checked}
            onCheckedChange={keepOpen.onCheckedChange}
          />
          {keepOpen.label}
        </label>
      ) : null}
      {secondaryAction}
      {/* TooltipProvider/Tooltip render no DOM and TooltipContent is portaled,
          so the submit button stays a direct child of the footer flex-wrap row
          and is never remounted as blockers appear or clear. */}
      <TooltipProvider delay={200}>
        <Tooltip>
          <TooltipTrigger render={submitButton} />
          {submitTooltip ? <TooltipContent side="top">{submitTooltip}</TooltipContent> : null}
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
