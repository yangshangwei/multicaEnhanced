"use client";

import { useCallback, useEffect, useState } from "react";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import {
  DEFAULT_SIDEBAR_NAVIGATION,
  sidebarNavigationOwner,
  useSidebarPreferences,
  type SidebarEntryId,
  type SidebarNavigationMode,
} from "@multica/core/navigation";

function readOwner(status: string, userId: string | null | undefined): string | null {
  if (status !== "authenticated") return null;
  try { return sidebarNavigationOwner(getApi().getBaseUrl(), userId); }
  catch { return null; }
}

/** Shared by settings and every sidebar; workspace/session identity never enters storage. */
export function useSidebarNavigationPreferences() {
  const userId = useAuthStore((state) => state.user?.id);
  const status = useAuthStore((state) => state.status);
  // Server changes pass through auth teardown/reinitialization in both platform shells.
  const owner = readOwner(status, userId);
  const [hydrated, setHydrated] = useState(false);
  const preferences = useSidebarPreferences((state) =>
    hydrated && owner ? state.navigationByOwner[owner] ?? DEFAULT_SIDEBAR_NAVIGATION : DEFAULT_SIDEBAR_NAVIGATION);

  useEffect(() => {
    if (!useSidebarPreferences.persist.hasHydrated()) void useSidebarPreferences.persist.rehydrate();
    // StorageAdapter reads synchronously; blocked/malformed storage also completes with defaults.
    setHydrated(useSidebarPreferences.persist.hasHydrated());
  }, []);

  const ready = hydrated && owner !== null;
  const currentOwner = useCallback(() => {
    const auth = useAuthStore.getState();
    return ready && owner === readOwner(auth.status, auth.user?.id) ? owner : null;
  }, [owner, ready]);
  const setMode = useCallback((mode: SidebarNavigationMode) => {
    const current = currentOwner();
    if (current) useSidebarPreferences.getState().setNavigationMode(current, mode);
  }, [currentOwner]);
  const markSimpleModeHintSeen = useCallback(() => {
    const current = currentOwner();
    if (current) useSidebarPreferences.getState().setSimpleModeHintSeen(current);
  }, [currentOwner]);
  const setPinnedEntryIds = useCallback((ids: readonly SidebarEntryId[]) => {
    const current = currentOwner();
    if (current) useSidebarPreferences.getState().setPinnedNavigation(current, ids);
  }, [currentOwner]);
  const resetPinnedEntryIds = useCallback(() => {
    const current = currentOwner();
    if (current) useSidebarPreferences.getState().resetPinnedNavigation(current);
  }, [currentOwner]);

  return { owner, ready, ...preferences, setMode, markSimpleModeHintSeen, setPinnedEntryIds, resetPinnedEntryIds };
}
