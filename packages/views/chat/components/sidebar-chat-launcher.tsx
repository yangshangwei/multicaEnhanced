"use client";

import { MessageCircle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useChatStore } from "@multica/core/chat";
import {
  chatSessionsOptions,
  countUnreadChatSessions,
  hasPendingChatTasksOptions,
} from "@multica/core/chat/queries";
import { createLogger } from "@multica/core/logger";
import { paths } from "@multica/core/paths";
import { useShortcut } from "@multica/core/shortcuts";
import type { Workspace } from "@multica/core/types";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { ShortcutKeycaps } from "../../common/shortcut-keycaps";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { isFloatingChatRouteSuppressed } from "../floating-chat-visibility";

const logger = createLogger("chat.ui");

interface SidebarChatLauncherProps {
  workspace: Workspace | null;
  activeWorkspace: boolean;
  /** Called right before opening the drawer (e.g. close compact mobile sidebar Sheet). */
  onBeforeOpen?: () => void;
}

function ActiveSidebarChatLauncher({
  workspace,
  onBeforeOpen,
}: {
  workspace: Workspace;
  onBeforeOpen?: () => void;
}) {
  const { t } = useT("chat");
  const isOpen = useChatStore((s) => s.isOpen);
  const toggle = useChatStore((s) => s.toggle);
  const shortcut = useShortcut("toggleChat");
  const { data: sessions = [] } = useQuery(chatSessionsOptions(workspace.id));
  // Only poll pending status while the drawer is closed (when open, ChatWindow
  // owns the detailed pending query — MUL-4159).
  const { data: hasPending } = useQuery({
    ...hasPendingChatTasksOptions(workspace.id),
    enabled: !isOpen,
  });

  const unreadSessionCount = countUnreadChatSessions(sessions);
  const isRunning = !isOpen && (hasPending?.has_pending ?? false);

  const tooltip = isRunning
    ? t(($) => $.fab.running)
    : unreadSessionCount > 0
      ? t(($) => $.fab.unread, { count: unreadSessionCount })
      : t(($) => $.fab.default);

  const handleClick = () => {
    logger.info("sidebar_launcher.click (toggle chat)", {
      isOpen,
      unreadSessionCount,
      isRunning,
    });
    if (!isOpen) onBeforeOpen?.();
    toggle();
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-chat-launcher=""
            data-sidebar="rail-chat-launcher"
            data-active={isOpen ? "true" : undefined}
            onClick={handleClick}
            aria-label={tooltip}
            aria-haspopup="dialog"
            aria-controls="floating-chat-window"
            aria-expanded={isOpen}
            title={tooltip}
            className={cn(
              "group/rail-btn relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:not-data-active:bg-sidebar-accent/70 hover:not-data-active:text-sidebar-accent-foreground data-active:bg-surface data-active:text-sidebar-accent-foreground data-active:shadow-2xs data-active:ring-1 data-active:ring-sidebar-border data-active:hover:bg-surface focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-10 [@media(any-pointer:coarse)]:size-10",
              isRunning && "animate-chat-impulse motion-reduce:animate-none",
            )}
          />
        }
      >
        <MessageCircle aria-hidden className="size-4" />
        {isRunning ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-info ring-2 ring-sidebar animate-pulse motion-reduce:animate-none"
          />
        ) : unreadSessionCount > 0 && !isOpen ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-brand ring-2 ring-sidebar"
          />
        ) : null}
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {tooltip}
        {shortcut ? <ShortcutKeycaps shortcut={shortcut} className="ml-1.5" /> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Non-obstructing global-rail trigger for the floating AI Chat context drawer.
 * Strictly gated to active workspace routes with floating chat enabled and
 * outside the full-page Chat tab so `/account` never issues chat queries.
 */
export function SidebarChatLauncher({
  workspace,
  activeWorkspace,
  onBeforeOpen,
}: SidebarChatLauncherProps) {
  const floatingChatEnabled = useChatStore((s) => s.floatingChatEnabled);
  const { pathname } = useNavigation();

  if (floatingChatEnabled !== true || !activeWorkspace || !workspace) {
    return null;
  }

  if (isFloatingChatRouteSuppressed(pathname, paths.workspace(workspace.slug).chat())) {
    return null;
  }

  return <ActiveSidebarChatLauncher workspace={workspace} onBeforeOpen={onBeforeOpen} />;
}
