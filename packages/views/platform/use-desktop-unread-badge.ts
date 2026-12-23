import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCollaborationScope } from "@multica/core/collaboration";
import { inboxEntryOptions } from "@multica/core/inbox";
import { useScopeHistoryStore } from "@multica/core/navigation";

type BadgeCapableAPI = {
  setUnreadBadge?: (count: number) => void;
};

function getDesktopAPI(): BadgeCapableAPI | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { desktopAPI?: BadgeCapableAPI }).desktopAPI;
}

/**
 * Mirror the account-level Action Required count onto the OS dock/taskbar
 * badge (Option A). No-op on web (no `desktopAPI`) and clears to 0 when signed
 * out or when only ordinary unread items remain.
 *
 * Aligns its workspace key fallback with the sidebar's remembered inbox
 * workspace so desktop account-level routes share the same React Query cache
 * entry instead of firing a duplicate `/api/me/inbox-entry` request.
 */
export function useDesktopUnreadBadge(wsId: string | null | undefined): void {
  const client = useQueryClient();
  const scope = useCollaborationScope();
  const signedIn = scope.userId !== "";
  const owner = JSON.stringify([scope.apiScope, scope.userId]);
  const rememberedWorkspace = useScopeHistoryStore((state) =>
    state.inboxOwner === owner ? state.inboxWorkspaceId : null,
  );
  const resolvedWsId = wsId ?? rememberedWorkspace ?? null;
  const entry = useQuery({
    ...inboxEntryOptions(client, scope, resolvedWsId),
    enabled: signedIn,
  });
  const count = signedIn && !entry.isError ? (entry.data?.account?.action_required_count ?? 0) : 0;
  useEffect(() => {
    getDesktopAPI()?.setUnreadBadge?.(count);
  }, [count]);
}
