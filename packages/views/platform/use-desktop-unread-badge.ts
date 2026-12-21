import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCollaborationScope } from "@multica/core/collaboration";
import { inboxEntryOptions } from "@multica/core/inbox";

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
 */
export function useDesktopUnreadBadge(wsId: string | null | undefined): void {
  const client = useQueryClient();
  const scope = useCollaborationScope();
  const signedIn = scope.userId !== "";
  const entry = useQuery({
    ...inboxEntryOptions(client, scope, wsId ?? null),
    enabled: signedIn,
  });
  const count = signedIn && !entry.isError ? (entry.data?.account?.action_required_count ?? 0) : 0;
  useEffect(() => {
    getDesktopAPI()?.setUnreadBadge?.(count);
  }, [count]);
}
