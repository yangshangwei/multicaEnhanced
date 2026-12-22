"use client";

import { type CSSProperties, useCallback, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@multica/ui/components/ui/button";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { DragStrip } from "@multica/views/platform";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import {
  completeOnboarding,
  ONBOARDING_STEP_ORDER,
  saveQuestionnaire,
  useBootstrapMika,
  useWelcomeStore,
  type OnboardingStep,
  type QuestionnaireAnswers,
} from "@multica/core/onboarding";
import { useWorkspaceList } from "@multica/core/workspace";
import type { AgentRuntime, Workspace } from "@multica/core/types";
import { StepWelcome } from "./steps/step-welcome";
import { StepShell } from "./components/step-shell";
import { StepAboutYou } from "./steps/step-about-you";
import { StepWorkspace } from "./steps/step-workspace";
import { StepRuntimeConnect } from "./steps/step-runtime-connect";
import { StepPlatformFork } from "./steps/step-platform-fork";
import { OnboardingLogoutButton } from "./components/onboarding-logout-button";
import { getMikaOnboarding, pickContentLang } from "./templates";
import { useT } from "../i18n";

const EMPTY_QUESTIONNAIRE: QuestionnaireAnswers = {
  source: [],
  source_other: null,
  source_skipped: false,
  role: null,
  role_other: null,
  role_skipped: false,
  use_case: [],
  use_case_other: null,
  use_case_skipped: false,
  version: 2,
};

/**
 * Coerce a stored questionnaire slot into the array shape used by the
 * current UI. Earlier versions of this app wrote `source` / `use_case`
 * as a single string; tolerate that on read so a user who started
 * onboarding before this change doesn't see their previous answer
 * disappear on re-entry. Empty string and null both collapse to [].
 */
function coerceToArray<T extends string>(value: unknown): T[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is T => typeof v === "string" && v.length > 0);
  }
  if (typeof value === "string" && value.length > 0) {
    return [value as T];
  }
  return [];
}

/**
 * Merge persisted answers into the empty default. Re-entry pre-fills
 * answered slots but treats `*_skipped` as fresh (the user can answer
 * this time) — the v1 skip marker is dropped on read, the analytics
 * record of the prior skip stays in the DB.
 */
function mergeQuestionnaire(
  raw: Record<string, unknown>,
): QuestionnaireAnswers {
  const merged = {
    ...EMPTY_QUESTIONNAIRE,
    ...(raw as Partial<QuestionnaireAnswers>),
  };
  return {
    ...merged,
    source: coerceToArray<QuestionnaireAnswers["source"][number]>(raw.source),
    use_case: coerceToArray<QuestionnaireAnswers["use_case"][number]>(
      raw.use_case,
    ),
    source_skipped: false,
    role_skipped: false,
    use_case_skipped: false,
  };
}

/**
 * Shell's onComplete contract carries the workspace plus an optional
 * destination. Workspace setup lands on Projects, with Mika still available
 * in chat after connecting a runtime.
 *
 * Three exit shapes feed onComplete:
 *   - Skip-existing (Welcome): completeOnboarding marks onboarded; navigate
 *     to the existing workspace's issue list.
 *   - Runtime-skipped (no runtime on Step 3): completeOnboarding marks
 *     onboarded; we push a {choice:"skip"} welcome signal and navigate
 *     to Projects. The welcome hook in the workspace shell creates
 *     one install-runtime guide issue on landing.
 *   - Runtime-connected: create or repair the workspace's Mika on the selected
 *     runtime, start one hidden onboarding kickoff, mark onboarding complete,
 *     and open Projects. Specialists are prepared only when chosen for a project.
 *
 * This file never touches createAgent / createIssue. The runtime-skipped
 * guide flow remains in `packages/views/workspace/welcome-after-onboarding.tsx`.
 */
interface OnboardingFlowProps {
  onComplete: (
    workspace?: Workspace,
    destination?: OnboardingDestination,
  ) => void;
  /** "new_workspace" skips first-run onboarding (Welcome, About you, Runtime)
   *  and opens directly on a single-step workspace creation form that lands in
   *  the new workspace's issue list. */
  mode?: OnboardingMode;
  /** Required in "new_workspace" mode: first-run onboarding has no way out
   *  except signing out, but someone creating a second workspace must be able
   *  to change their mind and return to where they were. */
  onCancel?: () => void;
  runtimeInstructions?: React.ReactNode;
  /** Desktop wires this to restart the bundled daemon so a freshly
   *  installed agent CLI gets picked up on the runtime step. Web omits
   *  it — its CLI install flow already runs on the user's machine and
   *  the embedded picker reacts to daemon:register events. */
  onRuntimeRefresh?: () => void | Promise<void>;
  /** Desktop wires this to the local daemon's live status so the runtime
   *  step doesn't flash "no runtime found" while the daemon is still booting
   *  or probing CLI versions (MUL-5119). Web omits it. */
  runtimesPending?: boolean;
}

export function OnboardingFlow(props: OnboardingFlowProps) {
  return <OnboardingStepFlow {...props} />;
}

function OnboardingStepFlow({
  onComplete,
  mode = "first_run",
  onCancel,
  runtimeInstructions,
  onRuntimeRefresh,
  runtimesPending,
}: OnboardingFlowProps) {
  const { t, i18n } = useT("onboarding");
  const user = useAuthStore((s) => s.user);
  if (!user) {
    throw new Error("OnboardingFlow requires an authenticated user");
  }

  // Questionnaire answers are server-persisted and pre-fill the per-
  // question steps on re-entry. That's the only piece of onboarding
  // state persisted across sessions — which step the user is on is
  // deliberately not saved. Both entry modes start at Welcome.
  const storedQuestionnaire = mergeQuestionnaire(user.onboarding_questionnaire);
  const [answers, setAnswers] = useState<QuestionnaireAnswers>(storedQuestionnaire);
  const currentAnswers = useRef(answers);
  const answerWrites = useRef<Promise<void>>(Promise.resolve());

  const isNewWorkspace = mode === "new_workspace";
  const [step, setStep] = useState<OnboardingStep>(() =>
    isNewWorkspace ? "workspace" : "welcome",
  );
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  // Raised by whichever step has a request in flight; locks Back and the
  // rail. Only the workspace step sets it today.
  const [stepBusy, setStepBusy] = useState(false);
  const bootstrapMika = useBootstrapMika(workspace?.id ?? "");

  // Fetched at Step 0 + Step 2 in first_run mode. Step 2 uses it to detect a
  // pre-existing workspace from an earlier abandoned onboarding (so
  // StepWorkspace shows "Continue with {name}" instead of CreateWorkspaceForm
  // — avoiding the slug conflict that creation would hit). Step 0 uses it to
  // decide whether to render the "I've done this before" skip button — only
  // shown when the user already has at least one workspace, otherwise skipping
  // would land them in limbo.
  const { workspaces, ready: workspacesReady } = useWorkspaceList({
    enabled: !isNewWorkspace && (step === "welcome" || step === "workspace"),
  });
  const existingWorkspace = isNewWorkspace
    ? null
    : (workspace ?? workspaces[0] ?? null);
  const canSkipWelcome = !isNewWorkspace && workspacesReady && workspaces.length > 0;

  // The `runtimeInstructions` slot is only plumbed by the web shell
  // (desktop bundles a daemon, so a CLI install card would be noise
  // there). We reuse its presence as the web signal rather than
  // introducing a redundant prop.
  const isWeb = !!runtimeInstructions;

  // Derive "what comes after `from`" from ONBOARDING_STEP_ORDER so
  // inserting/reordering a persisted step only requires editing the
  // canonical array. Returns null if `from` is the last persisted step
  // or not in the array (callers fall back to bespoke routing).
  const nextStep = useCallback((from: OnboardingStep): OnboardingStep | null => {
    const idx = ONBOARDING_STEP_ORDER.indexOf(from);
    if (idx < 0 || idx >= ONBOARDING_STEP_ORDER.length - 1) return null;
    return ONBOARDING_STEP_ORDER[idx + 1]!;
  }, []);

  const advanceFrom = useCallback(
    (from: OnboardingStep) => {
      const next = nextStep(from);
      if (next) setStep(next);
    },
    [nextStep],
  );

  const handleWelcomeNext = useCallback(() => {
    // Welcome is intentionally not in ONBOARDING_STEP_ORDER (it's a
    // product intro, not a persisted step), so the first persisted
    // step is hard-coded as the entry point.
    setStep(ONBOARDING_STEP_ORDER[0]!);
  }, []);

  // The API replaces the whole questionnaire. Keep saves in selection order
  // without blocking local interaction, and keep effects out of state updaters.
  const applyAnswers = useCallback(
    (patch: Partial<QuestionnaireAnswers>) => {
      const next = { ...currentAnswers.current, ...patch };
      currentAnswers.current = next;
      setAnswers(next);
      const scope = api.getSessionScope();
      const pending = answerWrites.current.catch(() => undefined).then(() => {
        if (api.getSessionScope() !== scope || useAuthStore.getState().user?.id !== user.id) {
          throw new DOMException("Onboarding session changed", "AbortError");
        }
        return saveQuestionnaire(next);
      });
      answerWrites.current = pending;
      void pending.catch((err) => {
        if (err instanceof Error) toast.error(err.message);
      });
    },
    [user.id],
  );

  // "I've done this before" path — returning user who already has a
  // workspace and just wants to land there. Marks onboarding complete
  // server-side (idempotent via COALESCE on onboarded_at) and navigates
  // without creating new workspace content.
  const handleWelcomeSkip = useCallback(async () => {
    try {
      await completeOnboarding("skip_existing", workspaces[0]?.id);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t(($) => $.errors.skip_failed),
      );
      return;
    }
    onComplete(workspaces[0] ?? undefined);
  }, [workspaces, onComplete]);

  const handleWorkspaceCreated = useCallback(
    (ws: Workspace) => {
      setWorkspace(ws);
      if (isNewWorkspace) {
        onComplete(ws, { kind: "issues" });
        return;
      }
      // Deliberately NOT setCurrentWorkspace: that singleton is also written by
      // the desktop tab system, which reclaims it whenever the new workspace
      // has no tab group yet. Racing it sent the rest of this flow — Mika, the
      // session, the kickoff — into the previously-active workspace. Every call
      // from here on names its target workspace instead, and the switch happens
      // once, on the navigation in onComplete.
      advanceFrom("workspace");
    },
    [advanceFrom, isNewWorkspace, onComplete],
  );

  const handleRuntimeNext = useCallback(
    async (rt: AgentRuntime | null, model?: string) => {
      if (!workspace) return;
      const scope = api.getSessionScope();
      const flushAnswers = async () => {
        await answerWrites.current.catch(() => undefined);
        if (api.getSessionScope() !== scope || useAuthStore.getState().user?.id !== user.id) {
          throw new DOMException("Onboarding session changed", "AbortError");
        }
        await saveQuestionnaire(currentAnswers.current);
      };
      // Mika remains available in chat; project setup is the next visible step.
      if (rt) {
        const contentLang = pickContentLang(i18n.language);
        try {
          // Drain earlier snapshots before flushing the final choice. A failed
          // autosave can recover here, but completion requires a confirmed save.
          await flushAnswers();
          await bootstrapMika.mutateAsync({
            workspaceSlug: workspace.slug,
            runtimeId: rt.id,
            model,
            ...getMikaOnboarding(contentLang),
          });
          await completeOnboarding("full", workspace.id);
          onComplete(workspace, { kind: "projects" });
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : t(($) => $.errors.mika_setup_failed),
          );
          throw err;
        }
        return;
      }
      try {
        await flushAnswers();
        await completeOnboarding("runtime_skipped", workspace.id);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : t(($) => $.errors.skip_failed),
        );
        return;
      }
      useWelcomeStore.getState().set({
        workspaceId: workspace.id,
        choice: "skip",
      });
      onComplete(workspace, { kind: "projects" });
    },
    [bootstrapMika, i18n.language, workspace, onComplete, t, user.id],
  );

  const handleBack = useCallback((from: OnboardingStep) => {
    const idx = ONBOARDING_STEP_ORDER.indexOf(from);
    if (idx <= 0) {
      // About you (the first persisted step) returns to Welcome.
      setStep("welcome");
      return;
    }
    const prev = ONBOARDING_STEP_ORDER[idx - 1]!;
    setStep(prev);
  }, []);

  // Once a workspace exists there is nothing left to cancel, so new-workspace
  // mode drops the back affordance on the runtime step. Walking back through
  // the questionnaire would allow cancelling and strand a workspace with no
  // runtime, no Mika, and no guidance. The remaining exits both end somewhere
  // coherent: Skip runs the
  // runtime-skipped path (guide issue + land in the new workspace), and
  // continuing provisions Mika.
  // Keep the account escape hatch in flow: the welcome header or progress rail.
  const headerTrailing = <OnboardingLogoutButton inline />;

  const runtimeStepBack = isNewWorkspace
    ? undefined
    : () => handleBack("runtime");

  // The rail only ever walks backwards — it renders earlier steps as links and
  // later ones as plain text, because moving forward has to run the current
  // step's validation and submit. Once a new workspace exists, earlier steps
  // are locked. Same invariant `runtimeStepBack` enforces.
  const handleStepChange = isNewWorkspace && workspace ? undefined : setStep;

  if (isNewWorkspace) {
    return (
      <div className="animate-onboarding-enter flex h-full min-h-0 flex-col bg-background">
        <DragStrip />
        <header className="flex shrink-0 items-center justify-between gap-3 px-6 pt-4 sm:px-10">
          <span
            role="img"
            aria-label={t(($) => $.step_nav.wordmark)}
            className="flex shrink-0 items-center"
          >
            <MulticaIcon className="size-5 shrink-0 text-foreground" noSpin />
          </span>
          <div
            className="flex items-center gap-2"
            style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
          >
            {onCancel && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancel}
                disabled={stepBusy}
              >
                {t(($) => $.common.cancel)}
                <X className="size-4" aria-hidden />
              </Button>
            )}
            {headerTrailing}
          </div>
        </header>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10 lg:px-14 lg:py-10">
          <div className="mx-auto flex min-h-full w-full max-w-[28rem] flex-col">
            <StepWorkspace
              existing={null}
              onCreated={handleWorkspaceCreated}
              onBusyChange={setStepBusy}
            />
          </div>
        </main>
      </div>
    );
  }

  // ONE shell for the whole flow, rendered here rather than by each step.
  // Every step used to render its own <StepShell>, and because each step is a
  // different component type React tore the shell down and built a new one on
  // every transition — remounting the "persistent" rail, restarting its canvas,
  // and replaying the shell's fade from opacity 0. That full-window re-fade is
  // the flash. Hoisting the shell makes the rail actually persistent and leaves
  // only the step body swapping.
  if (step === "welcome") {
    return (
      <StepWelcome
        onNext={handleWelcomeNext}
        onSkip={canSkipWelcome ? handleWelcomeSkip : undefined}
        onCancel={isNewWorkspace ? onCancel : undefined}
        headerTrailing={headerTrailing}
        isWeb={isWeb}
      />
    );
  }

  const stepBack =
    step === "about_you"
      ? () => handleBack("about_you")
      : step === "workspace"
        ? () => handleBack("workspace")
        : runtimeStepBack;

  return (
    <StepShell
      currentStep={step}
      onBack={stepBack}
      backDisabled={stepBusy}
      onStepChange={handleStepChange}
      chromeFooter={headerTrailing}
    >
      {step === "about_you" && (
        <StepAboutYou
          answers={answers}
          onChange={applyAnswers}
          onAdvance={() => advanceFrom("about_you")}
          onSkip={() => advanceFrom("about_you")}
        />
      )}

      {step === "workspace" && (
        <StepWorkspace
          existing={existingWorkspace}
          onCreated={handleWorkspaceCreated}
          onBusyChange={setStepBusy}
        />
      )}

      {/* Step 3 has two paths:
            - Desktop (no cliInstructions slot) drives the local daemon's
              runtime list directly.
            - Web offers Desktop / CLI; the CLI dialog embeds the live probe. */}
      {step === "runtime" &&
        workspace &&
        (!runtimeInstructions ? (
          <StepRuntimeConnect
            wsId={workspace.id}
            wsSlug={workspace.slug}
            onNext={handleRuntimeNext}
            onRefresh={onRuntimeRefresh}
            runtimesPending={runtimesPending}
          />
        ) : (
          <StepPlatformFork
            wsId={workspace.id}
            wsSlug={workspace.slug}
            onNext={handleRuntimeNext}
            cliInstructions={runtimeInstructions}
          />
        ))}
    </StepShell>
  );
}

export type OnboardingMode = "first_run" | "new_workspace";

export type OnboardingDestination =
  | { kind: "projects" }
  | { kind: "issues" }
  | { kind: "issue"; issueId: string }
  | {
      kind: "chat";
      sessionId: string;
    };

export type { OnboardingStep };
