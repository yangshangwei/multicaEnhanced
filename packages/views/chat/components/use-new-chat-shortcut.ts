import { useEffect, useRef } from "react";
import type { Agent } from "@multica/core/types";

export function useNewChatShortcut(agent: Agent | null, startNewChat: (agent: Agent) => void) {
  // Desktop shortcut: Mod+N starts a new conversation with the active agent.
  const startNewChatRef = useRef(startNewChat);
  startNewChatRef.current = startNewChat;
  useEffect(() => {
    if (!agent) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
        if (document.querySelector('[role="dialog"][data-open], [data-slot="dialog-content"]')) {
          return;
        }
        e.preventDefault();
        startNewChatRef.current(agent);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [agent]);
}
