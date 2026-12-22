"use client";

import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useModalStore, type WorkspaceIssueCreationIntent } from "@multica/core/modals";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useCurrentWorkspace } from "@multica/core/paths";
import { getCurrentSlug, getCurrentWsId, subscribeToCurrentSlug } from "@multica/core/platform";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores/create-mode-store";
import { currentPath, useNavigation } from "../navigation";
import { CollaborationConversionOverlayHost } from "../collaboration/conversion-overlay-host";
import { IssueLimitUpgradeDialog } from "./issue-limit-upgrade-dialog";

const CreateIssueDialog = lazy(() =>
  import("./create-issue-dialog").then((m) => ({ default: m.CreateIssueDialog })),
);
const CreateProjectModal = lazy(() =>
  import("./create-project").then((m) => ({ default: m.CreateProjectModal })),
);
const FeedbackModal = lazy(() =>
  import("./feedback").then((m) => ({ default: m.FeedbackModal })),
);
const SetParentIssueModal = lazy(() =>
  import("./set-parent-issue").then((m) => ({ default: m.SetParentIssueModal })),
);
const AddChildIssueModal = lazy(() =>
  import("./add-child-issue").then((m) => ({ default: m.AddChildIssueModal })),
);
const DeleteIssueConfirmModal = lazy(() =>
  import("./delete-issue-confirm").then((m) => ({ default: m.DeleteIssueConfirmModal })),
);
const RunConfirmModal = lazy(() =>
  import("./run-confirm").then((m) => ({ default: m.RunConfirmModal })),
);
const IssueCompletionHintModal = lazy(() =>
  import("./issue-completion-hint").then((m) => ({ default: m.IssueCompletionHintModal })),
);
const IssueCompletionAuthorizationModal = lazy(() =>
  import("./issue-completion-authorization").then((m) => ({
    default: m.IssueCompletionAuthorizationModal,
  })),
);

export function ModalRegistry({ workspaceOnly = false }: { workspaceOnly?: boolean }) {
  const modal = useModalStore((s) => s.modal);
  const data = useModalStore((s) => s.data);
  const close = useModalStore((s) => s.close);
  const workspaceIssueCreation = useModalStore((s) => s.workspaceIssueCreation);

  let activeModal: ReactNode = null;
  switch (modal) {
    // Both modal types open the same shell so the in-modal mode switch is
    // instant — only the inner panel swaps, the Dialog Root stays mounted.
    case "create-issue":
      activeModal = (
        <CreateIssueDialog
          onClose={close}
          initialMode="manual"
          data={data}
        />
      );
      break;
    case "quick-create-issue":
      activeModal = (
        <CreateIssueDialog
          onClose={close}
          initialMode="agent"
          data={data}
        />
      );
      break;
    case "create-project":
      activeModal = <CreateProjectModal onClose={close} data={data} />;
      break;
    case "feedback":
      activeModal = workspaceOnly ? null : <FeedbackModal onClose={close} data={data} />;
      break;
    case "issue-set-parent":
      activeModal = <SetParentIssueModal onClose={close} data={data} />;
      break;
    case "issue-add-child":
      activeModal = <AddChildIssueModal onClose={close} data={data} />;
      break;
    case "issue-delete-confirm":
      activeModal = <DeleteIssueConfirmModal onClose={close} data={data} />;
      break;
    case "issue-run-confirm":
      activeModal = <RunConfirmModal onClose={close} data={data} />;
      break;
    case "issue-completion-hint":
      activeModal = <IssueCompletionHintModal onClose={close} data={data} />;
      break;
    case "issue-completion-authorization":
      activeModal = <IssueCompletionAuthorizationModal onClose={close} data={data} />;
      break;
  }

  return (
    <>
      {!workspaceOnly && workspaceIssueCreation && <WorkspaceIssueCreationHandoff intent={workspaceIssueCreation} />}
      {activeModal && <Suspense fallback={null}>{activeModal}</Suspense>}
      <IssueLimitUpgradeDialog />
      {!workspaceOnly && <CollaborationConversionOverlayHost />}
    </>
  );
}

/** Only this real workspace host may admit an account-side creation intent. */
function WorkspaceIssueCreationHandoff({ intent }: { intent: WorkspaceIssueCreationIntent }) {
  const workspace = useCurrentWorkspace();
  const navigation = useNavigation();
  const path = currentPath(navigation);
  const userId = useAuthStore((state) => state.user?.id);
  const status = useAuthStore((state) => state.status);
  const currentSlug = useSyncExternalStore(subscribeToCurrentSlug, getCurrentSlug, () => null);

  useEffect(() => {
    const client = getApi();
    const viewer = useAuthStore.getState();
    const ready = workspace?.id === getCurrentWsId() && workspace?.slug === currentSlug;
    const consumed = useModalStore.getState().reconcileWorkspaceIssueCreation(intent, {
      api: client,
      sessionScope: client.getSessionScope(),
      userId: viewer.status === "authenticated" ? viewer.user?.id ?? null : null,
      path,
      workspaceId: ready ? workspace?.id : null,
      workspaceSlug: ready ? workspace?.slug : null,
    });
    if (consumed) openCreateIssueWithPreference();
  }, [intent, path, workspace?.id, workspace?.slug, currentSlug, userId, status]);

  return null;
}

/** Account shells retain feedback and content-free conversion recovery. */
export function FeedbackModalHost() {
  const modal = useModalStore((s) => s.modal);
  const data = useModalStore((s) => s.data);
  const close = useModalStore((s) => s.close);

  return <>
    <CollaborationConversionOverlayHost />
    {modal === "feedback" && (
      <Suspense fallback={null}>
        <FeedbackModal onClose={close} data={data} />
      </Suspense>
    )}
  </>;
}
