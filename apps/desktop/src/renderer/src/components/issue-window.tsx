import { useEffect, useMemo, useState } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  useParams,
  useRouteError,
} from "react-router-dom";
import { AlertTriangle, RotateCw, X } from "lucide-react";
import { useAuthStore } from "@multica/core/auth";
import { setCurrentWorkspace } from "@multica/core/platform";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { useWorkspaceList } from "@multica/core/workspace";
import { Button } from "@multica/ui/components/ui/button";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { ModalRegistry } from "@multica/views/modals/registry";
import { WorkspacePresencePrefetch } from "@multica/views/layout/workspace-presence-prefetch";
import { DragStrip } from "@multica/views/platform";
import { useT } from "@multica/views/i18n";
import type { IssueWindowContext } from "../../../shared/issue-window";
import { DesktopConnectionRecoveryBoundary } from "./connection-recovery-boundary";
import { useWorkspaceConnectionRecovery } from "../hooks/use-workspace-connection-recovery";
import { IssueWindowNavigationProvider } from "../platform/issue-window-navigation";
import { lazyRoute } from "../platform/lazy-route";

const loadIssueDetailPage = () =>
  import("../pages/issue-detail-page").then((m) => ({
    default: m.IssueDetailPage,
  }));
// A dedicated issue window always renders IssueDetailPage immediately — kick
// off its chunk fetch as soon as IssueWindow itself loads.
void loadIssueDetailPage();
const IssueDetailPage = lazyRoute(loadIssueDetailPage);
const DesktopAccountWorkbenchRoute = lazyRoute(() =>
  import("../platform/account-workbench-route").then((m) => ({
    default: m.DesktopAccountWorkbenchRoute,
  })),
);

export function IssueWindow({ context }: { context: IssueWindowContext }) {
  const router = useMemo(
    () =>
      createMemoryRouter(
        [
          {
            path: "account",
            element: (
              <IssueWindowNavigationProvider>
                <IssueWindowFrame>
                  <DesktopAccountWorkbenchRoute />
                </IssueWindowFrame>
              </IssueWindowNavigationProvider>
            ),
            errorElement: <IssueWindowRouteError />,
          },
          {
            path: ":workspaceSlug/issues/:id",
            element: <IssueWindowRoute />,
            errorElement: <IssueWindowRouteError />,
          },
        ],
        { initialEntries: [context.path] },
      ),
    [context.path],
  );

  return <RouterProvider router={router} />;
}

function DeferredWorkspacePresencePrefetch() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 2500);
    return () => window.clearTimeout(timer);
  }, []);
  return ready ? <WorkspacePresencePrefetch /> : null;
}

function IssueWindowRoute() {
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const user = useAuthStore((state) => state.user);
  const enabled = !!user && !!workspaceSlug;
  const list = useWorkspaceList({ enabled });
  const { workspaces, ready } = list;
  const { recovery, retry } = useWorkspaceConnectionRecovery(list, enabled);
  const workspace = workspaces.find((item) => item.slug === workspaceSlug);

  if (workspace && workspaceSlug) {
    setCurrentWorkspace(workspaceSlug, workspace.id);
  }

  return (
    <DesktopConnectionRecoveryBoundary recovery={recovery} onRetry={retry}>
      {!ready ? (
      <IssueWindowFrame>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <MulticaIcon className="size-6 animate-pulse" />
        </div>
      </IssueWindowFrame>
      ) : !workspace || !workspaceSlug ? <IssueWindowUnavailable /> : (
    <WorkspaceSlugProvider slug={workspaceSlug}>
      <IssueWindowNavigationProvider>
        <DeferredWorkspacePresencePrefetch />
        <IssueWindowFrame>
          <IssueDetailPage onDelete={() => window.desktopAPI.closeWindow()} />
        </IssueWindowFrame>
        <ModalRegistry />
      </IssueWindowNavigationProvider>
    </WorkspaceSlugProvider>
      )}
    </DesktopConnectionRecoveryBoundary>
  );
}

function IssueWindowFrame({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-dedicated-issue-window="true"
      className="flex h-screen min-h-0 flex-col bg-page-canvas text-foreground"
    >
      <DragStrip />
      <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>
    </div>
  );
}

function IssueWindowUnavailable() {
  const { t } = useT("desktop");

  return (
    <IssueWindowFrame>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="rounded-full bg-muted p-3 text-muted-foreground">
          <AlertTriangle className="size-6" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h1 className="text-title font-semibold">{t(($) => $.errors.issue_unavailable.title)}</h1>
          <p className="text-body text-muted-foreground">
            {t(($) => $.errors.issue_unavailable.description)}
          </p>
        </div>
        <Button variant="outline" onClick={() => window.desktopAPI.closeWindow()}>
          {t(($) => $.errors.actions.close_window)}
        </Button>
      </div>
    </IssueWindowFrame>
  );
}

function IssueWindowRouteError() {
  const { t } = useT("desktop");
  const error = useRouteError();
  const message = error instanceof Error && error.message ? error.message : t(($) => $.errors.unknown);

  return (
    <IssueWindowFrame>
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-8 text-center"
      >
        <div className="rounded-full bg-destructive/10 p-3 text-destructive-foreground">
          <AlertTriangle className="size-6" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h1 className="text-title font-semibold">{t(($) => $.errors.issue_window.title)}</h1>
          <p className="max-w-lg truncate text-body text-muted-foreground">
            {message}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => window.location.reload()}>
            <RotateCw className="size-4" aria-hidden="true" />
            {t(($) => $.errors.actions.reload)}
          </Button>
          <Button variant="outline" onClick={() => window.desktopAPI.closeWindow()}>
            <X className="size-4" aria-hidden="true" />
            {t(($) => $.errors.actions.close_window)}
          </Button>
        </div>
      </div>
    </IssueWindowFrame>
  );
}
