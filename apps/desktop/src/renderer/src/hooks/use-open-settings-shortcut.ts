import { useEffect } from "react";
import { useAuthStore } from "@multica/core/auth";
import { useModalStore } from "@multica/core/modals";
import { paths } from "@multica/core/paths";
import { useTabStore } from "@/stores/tab-store";
import { useWindowOverlayStore } from "@/stores/window-overlay-store";

/**
 * Open Settings for the active workspace, or Personal Settings when in Account
 * scope / without an active workspace, the way Cmd/Ctrl+, does it.
 *
 * Open-or-activate (`openTab`) rather than in-tab navigation: a preferences
 * chord should never discard the page the user was working on, and pressing
 * it twice should return to the Settings tab that is already open instead of
 * stacking duplicates.
 *
 * No-ops when logged out or while a pre-workspace overlay (onboarding, invite,
 * create workspace) covers the window.
 */
export function openSettingsTab(): void {
  if (useWindowOverlayStore.getState().overlay) return;
  const store = useTabStore.getState();
  const slug = store.activeScope !== "account" ? store.activeWorkspaceSlug : null;
  if (slug) {
    // Empty seed title: the tab bar derives the real one from the URL, same as
    // every other programmatic openTab caller.
    store.openTab(paths.workspace(slug).settings(), "", { activate: true });
    return;
  }
  const auth = useAuthStore.getState?.();
  if (auth && auth.status !== "authenticated") return;
  if (!auth && store.activeScope !== "account") return;
  useModalStore.getState().requestOpenPersonalSettings("profile");
}

/**
 * Cmd/Ctrl+, opens Settings — matched in the main process (see
 * main/keyboard-shortcuts.ts) so it fires from any window and any focus
 * context, then delivered here.
 *
 * Only the tabbed main window subscribes: main routes the chord to that
 * window regardless of which one had focus, and a second subscriber in an
 * issue window would drain the request into a renderer that has no tabs.
 */
export function useOpenSettingsShortcut(): void {
  useEffect(() => {
    if (window.desktopAPI.windowContext?.kind === "issue") return undefined;
    // Optional call keeps renderer HMR safe while an old preload is still
    // attached to a refreshed React tree, same as reportAuthSession in App.
    return window.desktopAPI.onOpenSettings?.(openSettingsTab);
  }, []);
}
