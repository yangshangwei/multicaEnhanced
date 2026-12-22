import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import { conversionOperationRevision, subscribeConversionOperations, readConversionScopeOperations, openConversion, useCollaborationScope, useConversionOverlayStore, type ConversionOverlayTarget } from "@multica/core/collaboration";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";

const CollaborationConversionEntry = lazy(() =>
  import("./conversion-form").then((m) => ({ default: m.CollaborationConversionEntry })),
);

/** Stable shell ownership survives the ordinary-detail to collaboration bridge. */
export function CollaborationConversionOverlayHost() {
  const { t } = useT("collaboration");
  const scope = useCollaborationScope();
  const target = useConversionOverlayStore(state => state.target);
  const open = useConversionOverlayStore(state => state.open);
  useSyncExternalStore(subscribeConversionOperations, conversionOperationRevision, () => 0);
  let pending: ReturnType<typeof readConversionScopeOperations> = [];
  let storageError = false;
  if (scope.userId) {
    try { pending = readConversionScopeOperations(scope); } catch { storageError = true; }
  }
  const first = pending[0];
  const sourceId = first?.sourceId, issueId = first?.issueId;
  useEffect(() => {
    if (!target && sourceId && issueId) openConversion(scope, sourceId, issueId);
  }, [target, scope, sourceId, issueId]);
  return <>
    {target && <OwnedConversionOverlay target={target} />}
    {!open && (first || storageError) && <div className="above-chat-launcher fixed right-4 z-50 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-background p-3 shadow-sm">
      {storageError ? <p role="alert">{t(($) => $.workflow.storageError)}</p>
        : first && <Button variant="outline" onClick={() => openConversion(scope, first.sourceId, first.issueId)}>{t(($) => $.conversion.recover)}</Button>}
    </div>}
  </>;
}
function OwnedConversionOverlay({ target }: { target: ConversionOverlayTarget }) {
  const scope = useCollaborationScope();
  const open = useConversionOverlayStore(state => state.open);
  const setOpen = useConversionOverlayStore(state => state.setOpen);
  const dismissScope = useConversionOverlayStore(state => state.dismissScope);
  const current = scope.server === target.scope.server && scope.userId === target.scope.userId && scope.apiScope === target.scope.apiScope;
  useEffect(() => { if (!current) dismissScope(target); }, [current, dismissScope, target]);
  if (!current) return null;
  return (
    <Suspense fallback={null}>
      <CollaborationConversionEntry key={`${scope.userId}:${scope.apiScope}:${target.sourceId}:${target.issueId}`} scope={scope} sourceId={target.sourceId} issueId={target.issueId} open={open} onOpenChange={setOpen} />
    </Suspense>
  );
}
