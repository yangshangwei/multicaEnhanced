"use client";

import { lazy, Suspense, useLayoutEffect, useState } from "react";
import { bindChatHostWorkspaceSlug, useChatStore } from "@multica/core/chat";
import { useWorkspacePaths, useWorkspaceScope } from "@multica/core/paths";
import { usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { useNavigation } from "../navigation";
import { ChatFab } from "./components/chat-fab";
import { isFloatingChatRouteSuppressed } from "./floating-chat-visibility";

const ChatWindow = lazy(() =>
  import("./components/chat-window").then((m) => ({ default: m.ChatWindow })),
);

/**
 * Mount point for the floating chat overlay (FAB + window). Rendered once in
 * each app shell's dashboard layout and inside explicit workspace panels (such
 * as the unified account inbox); owns the gates that decide whether the overlay
 * exists at all:
 *
 *  1. The floating-chat preference in Settings → Preferences (`floatingChatEnabled`). When a user turns
 *     the floating window off, Chat lives only in its dedicated tab.
 *  2. The Chat tab route itself. On `/:slug/chat` the full-page surface already
 *     owns the conversation, so a floating copy of the same `activeSessionId`
 *     would be pure duplication — hide it there.
 */
export function FloatingChat() {
  const enabled = useChatStore((s) => s.floatingChatEnabled);
  const isOpen = useChatStore((s) => s.isOpen);
  const [hasOpened, setHasOpened] = useState(isOpen);
  const [openedOnDemand, setOpenedOnDemand] = useState(false);
  if (isOpen && !hasOpened) {
    setHasOpened(true);
    setOpenedOnDemand(true);
  }
  const { pathname } = useNavigation();
  const wsPaths = useWorkspacePaths();
  const explicitScope = useWorkspaceScope();
  const visible = usePopupVisibility();
  const explicitSlug = explicitScope && visible ? explicitScope.slug : null;

  useLayoutEffect(() => {
    if (!explicitSlug) return;
    return bindChatHostWorkspaceSlug(explicitSlug);
  }, [explicitSlug]);

  if (!enabled) return null;
  if (explicitScope && !visible) return null;
  // Suppress on the Chat tab — it renders the same conversation full-page.
  if (isFloatingChatRouteSuppressed(pathname, wsPaths.chat())) return null;

  return (
    <>
      {hasOpened && (
        <Suspense fallback={null}>
          <ChatWindow autoFocusOnMount={openedOnDemand} />
        </Suspense>
      )}
      <ChatFab />
    </>
  );
}
