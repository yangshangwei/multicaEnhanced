import { lazy, Suspense, useMemo } from "react";
import { DragStrip } from "@multica/views/platform";
import { PageLoading } from "@multica/views/common/page-loading";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@multica/views/navigation";
import { paths } from "@multica/core/paths";
import { workspaceListOptions } from "@multica/core/workspace/queries";
import { useWindowOverlayStore } from "@/stores/window-overlay-store";
import { createDesktopLoginCredentialAdapter } from "../platform/login-credentials";
import { useLocalRuntimesPending } from "../platform/use-local-runtimes-pending";

const PasswordForm = lazy(() =>
  import("@multica/views/auth").then((m) => ({ default: m.PasswordForm })),
);
const InvitePage = lazy(() =>
  import("@multica/views/invite").then((m) => ({ default: m.InvitePage })),
);
const InvitationsPage = lazy(() =>
  import("@multica/views/invitations").then((m) => ({ default: m.InvitationsPage })),
);
const OnboardingFlow = lazy(() =>
  import("@multica/views/onboarding").then((m) => ({ default: m.OnboardingFlow })),
);

/**
 * Window-level transition overlay: renders above the tab system when the
 * user is in a pre-workspace flow (onboarding, create workspace, accept
 * invite).
 *
 * This component is intentionally thin — just a fixed positioning shell
 * that covers the tab system. It does NOT hide traffic lights or provide
 * a drag strip: each contained view (OnboardingFlow, NewWorkspacePage,
 * InvitePage) renders its own `<DragStrip />` as a flex-child at top so
 * native macOS traffic lights stay visible and the page content can fill
 * the window edge-to-edge. This matches the Linear/Notion/Arc pattern for
 * pre-dashboard flows and keeps platform chrome consistent across every
 * "not-in-dashboard" surface.
 *
 * All UX affordances (Back button, Log out button, welcome copy, invite
 * card) live inside the shared view components under `packages/views/`,
 * so web and desktop render identical content.
 */
export function WindowOverlay() {
  const overlay = useWindowOverlayStore((s) => s.overlay);
  const apiUrl = window.desktopAPI?.runtimeConfig?.ok
    ? window.desktopAPI.runtimeConfig.config.apiUrl
    : "";
  const credentialAdapter = useMemo(
    () => createDesktopLoginCredentialAdapter(apiUrl),
    [apiUrl],
  );
  if (!overlay) return null;
  if (overlay.type === "account-setup" || overlay.type === "password-change") {
    return (
      <div className="fixed inset-0 z-50 flex flex-col overflow-auto bg-background">
        <DragStrip />
        <Suspense fallback={<PageLoading desktop />}>
          <PasswordForm
            mode={overlay.type === "account-setup" ? "setup" : "change"}
            credentialAdapter={credentialAdapter}
            onSuccess={() => useWindowOverlayStore.getState().close()}
          />
        </Suspense>
      </div>
    );
  }
  return <WindowOverlayInner />;
}

function WindowOverlayInner() {
  const overlay = useWindowOverlayStore((s) => s.overlay);
  const close = useWindowOverlayStore((s) => s.close);
  const { push } = useNavigation();
  const { data: wsList = [] } = useQuery(workspaceListOptions());
  // Live local-daemon signal for the onboarding runtime step so it doesn't
  // flash "no runtime found" while the daemon is still probing CLI versions.
  const runtimesPending = useLocalRuntimesPending();

  if (!overlay) return null;

  // Back is only meaningful when there's somewhere to go — i.e. the user
  // has at least one workspace. Zero-workspace users can only Log out or
  // complete the flow.
  const onBack = wsList.length > 0 ? close : undefined;

  // The daemon's PATH probe runs once at boot, so a newly-installed CLI
  // (Claude / Codex / Cursor) does not show up until the daemon is bounced.
  // First-run onboarding uses this when the user hits Refresh on the runtime step.
  const restartDaemon = async () => {
    await window.daemonAPI?.restart?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-auto bg-background">
      <Suspense fallback={<PageLoading desktop />}>
      {/* Single-step workspace creation for existing users: skips Welcome,
          About you, and Runtime steps and opens the new workspace's issues. */}
      {overlay.type === "new-workspace" && (
        <OnboardingFlow
          mode="new_workspace"
          onCancel={onBack}
          onComplete={(ws, destination) => {
            close();
            if (ws && destination?.kind === "projects") {
              push(paths.workspace(ws.slug).projects());
            } else if (ws && destination?.kind === "issues") {
              push(paths.workspace(ws.slug).issues());
            } else if (ws && destination?.kind === "chat") {
              push(paths.workspace(ws.slug).chatSession(destination.sessionId));
            } else if (ws && destination?.kind === "issue") {
              push(paths.workspace(ws.slug).issueDetail(destination.issueId));
            } else if (ws) {
              push(paths.workspace(ws.slug).issues());
            }
          }}
        />
      )}
      {overlay.type === "invite" && (
        <InvitePage
          invitationId={overlay.invitationId}
          onBack={onBack}
        />
      )}
      {overlay.type === "invitations" && <InvitationsPage />}
      {overlay.type === "onboarding" && (
        <OnboardingFlow
          onComplete={(ws, destination) => {
            close();
            if (ws && destination?.kind === "projects") {
              push(paths.workspace(ws.slug).projects());
            } else if (ws && destination?.kind === "chat") {
              push(
                paths.workspace(ws.slug).chatSession(destination.sessionId),
              );
            } else if (ws && destination?.kind === "issue") {
              push(
                paths.workspace(ws.slug).issueDetail(destination.issueId),
              );
            } else if (ws) {
              push(paths.workspace(ws.slug).issues());
            } else {
              push(paths.root());
            }
          }}
          // Restart the bundled daemon when the user hits Refresh on
          onRuntimeRefresh={restartDaemon}
          runtimesPending={runtimesPending}
        />
      )}
      </Suspense>
    </div>
  );
}
