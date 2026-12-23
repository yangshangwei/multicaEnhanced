"use client";

import { useEffect } from "react";
import { useSidebar } from "@multica/ui/components/ui/sidebar";
import {
  createSequenceTracker,
  getShortcut,
  isEditableShortcutTarget,
  isPortalLayerShortcutTarget,
  shortcutMatchesEvent,
  SHORTCUT_ACTION_BY_ID,
  useShortcutStore,
  type SequenceBinding,
  type ShortcutActionId,
} from "@multica/core/shortcuts";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useChatStore } from "@multica/core/chat";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores";
import { useModalStore } from "@multica/core/modals";
import {
  accountPath,
  inboxPath,
  knowledgePath,
  paths,
  useWorkspaceSlug,
} from "@multica/core/paths";
import { getCurrentWsId } from "@multica/core/platform";
import type { Workspace } from "@multica/core/types";
import { isImeComposing } from "@multica/core/utils";
import { isFloatingChatRouteSuppressed } from "../chat/floating-chat-visibility";
import { currentPath, useNavigation } from "../navigation";
import { useSearchStore } from "../search/search-store";

const GLOBAL_ACTIONS: readonly ShortcutActionId[] = [
  "openSearch",
  "createIssue",
  "toggleSidebar",
  "toggleChat",
  "goBack",
  "goForward",
  "goInbox",
  "goChat",
  "goMyIssues",
  "goIssues",
  "goProjects",
  "goAutopilots",
  "goAgents",
  "goSquads",
  "goUsage",
  "goRuntimes",
  "goSkills",
  "goKnowledge",
  "goCollaboration",
  "goSettings",
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function safeInboxPath(workspaceId?: string | null): string {
  return inboxPath({
    workspaceId: workspaceId && UUID_RE.test(workspaceId) ? workspaceId : null,
  });
}

function isSequenceBlocked(target: EventTarget | null): boolean {
  if (isEditableShortcutTarget(target)) return true;
  if (useSearchStore.getState().open) return true;
  if (useModalStore.getState().modal !== null) return true;
  if (isPortalLayerShortcutTarget(target)) return true;
  if (
    typeof document !== "undefined" &&
    document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
  ) {
    return true;
  }
  return false;
}

export function shouldIgnoreGlobalShortcutEvent(event: KeyboardEvent): boolean {
  return event.defaultPrevented || event.repeat || isImeComposing(event);
}

export interface GlobalShortcutsProps {
  /** Navigation preview workspace used when outside an active workspace route (e.g. /account). */
  navigationWorkspace?: Workspace | null;
}

/** Executes configurable product-level shortcuts inside the dashboard and account shells. */
export function GlobalShortcuts({ navigationWorkspace }: GlobalShortcutsProps = {}) {
  const { toggleSidebar } = useSidebar();
  const navigation = useNavigation();
  const activeSlug = useWorkspaceSlug();

  // Subscribe so changing a binding in Settings immediately refreshes the
  // listener closure; getShortcut remains useful to non-React call sites.
  const overrides = useShortcutStore((state) => state.overrides);

  useEffect(() => {
    const targetSlug = activeSlug ?? navigationWorkspace?.slug ?? null;
    const workspacePaths = targetSlug ? paths.workspace(targetSlug) : null;
    const chatPath = workspacePaths?.chat() ?? null;
    const destinations: Partial<Record<ShortcutActionId, string>> = workspacePaths
      ? {
          goChat: workspacePaths.chat(),
          goMyIssues: workspacePaths.myIssues(),
          goIssues: workspacePaths.issues(),
          goProjects: workspacePaths.projects(),
          goAutopilots: workspacePaths.autopilots(),
          goAgents: workspacePaths.agents(),
          goSquads: workspacePaths.squads(),
          goUsage: workspacePaths.usage(),
          goRuntimes: workspacePaths.runtimes(),
          goSkills: workspacePaths.skills(),
          goSettings: workspacePaths.settings(),
        }
      : {};

    const sequenceBindings: SequenceBinding[] = [];
    for (const id of GLOBAL_ACTIONS) {
      const def = SHORTCUT_ACTION_BY_ID[id];
      // A user-defined single-chord override takes priority over the default sequence.
      if (def.defaultSequence && getShortcut(id) === null) {
        sequenceBindings.push({ id, sequence: def.defaultSequence });
      }
    }
    const sequenceTracker = createSequenceTracker();

    // Read at press time rather than subscribing: the preference only matters
    // the instant the chord fires, and the overlay is gone from the Chat tab
    // and outside active workspace routes.
    const canToggleFloatingChat = () =>
      activeSlug !== null &&
      chatPath !== null &&
      useChatStore.getState().floatingChatEnabled &&
      !isFloatingChatRouteSuppressed(navigation.pathname, chatPath);

    const executeAction = (actionId: ShortcutActionId) => {
      if (actionId === "openSearch") {
        useSearchStore.getState().toggle();
        return;
      }
      if (actionId === "toggleChat") {
        useChatStore.getState().toggle();
        return;
      }
      if (actionId === "toggleSidebar") {
        toggleSidebar();
        return;
      }
      if (actionId === "goBack") {
        navigation.back();
        return;
      }
      if (actionId === "goForward") {
        // Optional on the adapter: an isolated window without a forward stack
        // leaves it undefined, in which case the chord is simply a no-op.
        navigation.forward?.();
        return;
      }
      if (actionId === "createIssue") {
        if (useModalStore.getState().modal) return;
        if (activeSlug) {
          const projectMatch = navigation.pathname.match(
            /^\/[^/]+\/projects\/([^/]+)$/,
          );
          const data = projectMatch
            ? { project_id: projectMatch[1] }
            : undefined;
          openCreateIssueWithPreference(data);
          return;
        }
        if (navigationWorkspace) {
          const viewer = useAuthStore.getState?.();
          if (!viewer || viewer.status !== "authenticated" || !viewer.user) return;
          const client = getApi();
          const targetPath = paths.workspace(navigationWorkspace.slug).issues();
          useModalStore.getState().queueWorkspaceIssueCreation({
            api: client,
            sessionScope: client.getSessionScope(),
            userId: viewer.user.id,
            workspaceId: navigationWorkspace.id,
            workspaceSlug: navigationWorkspace.slug,
            originPath: currentPath(navigation),
            targetPath,
          });
          navigation.push(targetPath);
        }
        return;
      }

      if (actionId === "goInbox") {
        const target = safeInboxPath(activeSlug ? getCurrentWsId() : null);
        if (target !== currentPath(navigation)) {
          navigation.push(target);
        }
        return;
      }

      if (actionId === "goKnowledge") {
        const target = knowledgePath();
        if (target !== currentPath(navigation)) {
          navigation.push(target);
        }
        return;
      }

      if (actionId === "goCollaboration") {
        const target = accountPath({ view: "current" });
        if (target !== currentPath(navigation)) {
          navigation.push(target);
        }
        return;
      }

      const destination = destinations[actionId];
      if (destination && destination !== navigation.pathname) {
        navigation.push(destination);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      // Component/editor handlers run before this document-level listener.
      // Respect their preventDefault instead of double-triggering a product
      // action after the focused control already consumed the same chord.
      if (shouldIgnoreGlobalShortcutEvent(event)) return;

      // When a 2-key sequence is already armed (e.g. `G` was just pressed),
      // let an unblocked bare follow-up complete it before plain single-letter
      // chords like `C` (createIssue) can steal the second key.
      const wasArmed =
        sequenceBindings.length > 0 && sequenceTracker.getPendingPrefix() !== null;
      if (wasArmed) {
        if (isSequenceBlocked(event.target)) {
          sequenceTracker.reset();
        } else {
          const step = sequenceTracker.handleKey(event, sequenceBindings);
          if (step.status === "matched") {
            event.preventDefault();
            executeAction(step.id);
            return;
          }
        }
      }

      const actionId = GLOBAL_ACTIONS.find((candidate) => {
        const action = SHORTCUT_ACTION_BY_ID[candidate];
        if (!action.allowInEditable && isEditableShortcutTarget(event.target)) {
          return false;
        }
        if (candidate === "toggleChat" && !canToggleFloatingChat()) return false;
        if (candidate === "createIssue" && !activeSlug && !navigationWorkspace) return false;
        return shortcutMatchesEvent(getShortcut(candidate), event);
      });
      if (actionId) {
        sequenceTracker.reset();
        event.preventDefault();
        executeAction(actionId);
        return;
      }

      if (wasArmed || sequenceBindings.length === 0) return;
      if (isSequenceBlocked(event.target)) {
        sequenceTracker.reset();
        return;
      }

      const step = sequenceTracker.handleKey(event, sequenceBindings);
      if (step.status === "matched") {
        event.preventDefault();
        executeAction(step.id);
      }
    };

    const handleBlur = () => {
      sequenceTracker.reset();
    };

    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleBlur);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleBlur);
    };
  }, [navigation, overrides, toggleSidebar, activeSlug, navigationWorkspace]);

  return null;
}
