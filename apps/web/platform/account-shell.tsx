"use client";

import type { ReactNode } from "react";
import { AppSidebar, GlobalShortcuts } from "@multica/views/layout";
import { SearchCommand, SearchTrigger } from "@multica/views/search";
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@multica/ui/components/ui/sidebar";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { FeedbackModalHost } from "@multica/views/modals/registry";
import { useWebSidebarNavigation } from "./scope-shell";

/** Account chrome previews workspace shortcuts without mounting workspace resources. */
export function WebAccountShell({ children }: { children: ReactNode }) {
  const sidebar = useWebSidebarNavigation();
  const compact = useIsCompact();
  return <SidebarProvider hasExternalTrigger={compact} className="h-full min-h-0 bg-app-shell">
    <GlobalShortcuts navigationWorkspace={sidebar.navigationWorkspace} />
    <AppSidebar {...sidebar} searchSlot={<SearchTrigger />} />
    <FeedbackModalHost />
    <SearchCommand
      navigationWorkspace={sidebar.navigationWorkspace}
      onWorkspaceSelect={sidebar.onWorkspaceSelect}
    />
    <SidebarInset className="relative min-h-0 min-w-0 overflow-hidden">
      <div className="flex min-h-12 shrink-0 items-center px-4 lg:hidden">
        <SidebarTrigger className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" />
      </div>
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
    </SidebarInset>
  </SidebarProvider>;
}
