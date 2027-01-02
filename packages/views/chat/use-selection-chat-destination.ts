"use client";

import { useChatStore } from "@multica/core/chat";
import { useWorkspacePaths } from "@multica/core/paths";
import { useNavigation } from "../navigation";
import { isFloatingChatRouteSuppressed } from "./floating-chat-visibility";

/** Keep the selection tooltip, question dialog and actual destination in sync. */
export function useSelectionChatDestination() {
  const navigation = useNavigation();
  const chatPath = useWorkspacePaths().chat();
  const enabled = useChatStore((state) => state.floatingChatEnabled);
  const supportsWindow = !isFloatingChatRouteSuppressed(navigation.pathname, chatPath);
  const openChat = (sessionId?: string) => {
    if (!sessionId) return navigation.push(chatPath);
    // The preference may have changed while the session was being created.
    const chat = useChatStore.getState();
    chat.setActiveSession(sessionId);
    if (supportsWindow && chat.floatingChatEnabled) chat.setOpen(true);
    else navigation.push(`${chatPath}?session=${encodeURIComponent(sessionId)}`);
  };
  return { floating: enabled && supportsWindow, openChat };
}
