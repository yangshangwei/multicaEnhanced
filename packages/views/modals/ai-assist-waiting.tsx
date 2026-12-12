"use client";

import { useEffect, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

export type AIAssistWaitPhase = "initial" | "elapsed" | "slow" | "stalled";

export const AI_ASSIST_WAIT_THRESHOLDS_MS = {
  elapsed: 3_000,
  slow: 10_000,
  stalled: 20_000,
} as const;

export function resolveWaitPhase(elapsedMs: number): AIAssistWaitPhase {
  if (elapsedMs >= AI_ASSIST_WAIT_THRESHOLDS_MS.stalled) return "stalled";
  if (elapsedMs >= AI_ASSIST_WAIT_THRESHOLDS_MS.slow) return "slow";
  if (elapsedMs >= AI_ASSIST_WAIT_THRESHOLDS_MS.elapsed) return "elapsed";
  return "initial";
}

export function useAIAssistWaitPhase(pending: boolean) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [continued, setContinued] = useState(false);

  useEffect(() => {
    if (!pending) {
      setElapsedMs(0);
      setContinued(false);
      return;
    }
    const startedAt = Date.now();
    setElapsedMs(0);
    setContinued(false);
    const timer = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAt));
    }, 200);
    return () => clearInterval(timer);
  }, [pending]);

  return {
    elapsedMs,
    secondsText: (elapsedMs / 1000).toFixed(1),
    phase: resolveWaitPhase(elapsedMs),
    continued,
    continueWaiting: () => setContinued(true),
  };
}

export interface AIAssistWaitStatusProps {
  pending: boolean;
  label: string;
  providerLabel?: string | null;
  onCancel?: () => void;
  onSwitchService?: () => void;
  onReturnManual?: () => void;
  showInlineCancel?: boolean;
  className?: string;
}

const touchBtn = "max-sm:min-h-11 pointer-coarse:min-h-11";

export function AIAssistWaitStatus({
  pending,
  label,
  providerLabel,
  onCancel,
  onSwitchService,
  onReturnManual,
  showInlineCancel = false,
  className,
}: AIAssistWaitStatusProps) {
  const { t } = useT("modals");
  const { phase, secondsText, continued, continueWaiting } = useAIAssistWaitPhase(pending);

  if (!pending) return null;

  const showActions = phase === "stalled" && !continued;

  return (
    <div className={cn("flex flex-col gap-1.5", className)} data-wait-phase={phase}>
      <div className="flex flex-wrap items-center gap-2">
        <span
          role="status"
          className={cn(
            "inline-flex items-center gap-1.5 text-caption",
            phase === "slow" || phase === "stalled" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              phase === "slow" || phase === "stalled" ? "bg-warning" : "bg-primary motion-safe:animate-pulse",
            )}
          />
          {phase === "initial" && <span>{label}</span>}
          {phase === "elapsed" && (
            <span className="tabular-nums">
              {t(($) => $.create_issue.ai_wait.waiting_seconds, { seconds: secondsText })}
            </span>
          )}
          {phase === "slow" && (
            <span className="tabular-nums">
              {t(($) => $.create_issue.ai_wait.slow_seconds, { seconds: secondsText })}
            </span>
          )}
          {phase === "stalled" && (
            <span className="tabular-nums">
              {t(($) => $.create_issue.ai_wait.stalled_seconds, { seconds: secondsText })}
            </span>
          )}
        </span>
        {providerLabel && (
          <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-micro text-muted-foreground">
            {providerLabel}
          </span>
        )}
        {showInlineCancel && onCancel && (
          <Button type="button" variant="outline" size="sm" className={touchBtn} onClick={onCancel}>
            {t(($) => $.create_issue.ai_optimize.cancel)}
          </Button>
        )}
      </div>
      {showActions && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-2">
          <Button type="button" variant="outline" size="sm" className={touchBtn} onClick={continueWaiting}>
            {t(($) => $.create_issue.ai_wait.continue_waiting)}
          </Button>
          {onSwitchService && (
            <Button type="button" variant="outline" size="sm" className={touchBtn} onClick={onSwitchService}>
              {t(($) => $.create_issue.ai_wait.switch_service)}
            </Button>
          )}
          {onReturnManual && (
            <Button type="button" variant="ghost" size="sm" className={touchBtn} onClick={onReturnManual}>
              {t(($) => $.create_issue.ai_wait.return_manual)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
