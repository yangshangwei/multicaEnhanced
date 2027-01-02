"use client";

import { useId } from "react";
import type { AdminCollaborationInput, AdminCollaborationResult } from "@multica/core/admin";
import { TechnicalDetails } from "../technical-details";
import { useCollaborationLabels } from "../../collaboration/labels";
import { useT } from "../../i18n";

export function AdminCollaborationReceipt({ input, receipt, refused = false }: { input: AdminCollaborationInput; receipt?: AdminCollaborationResult; refused?: boolean }) {
  const { t } = useT("admin");
  const id = useId();
  const labels = useCollaborationLabels();
  const result = receipt?.result;
  return <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-4">
    <h2 id={`${id}-title`} className="text-body-lg font-semibold">{result ? t($ => $.collaboration.receiptTitle) : refused ? t($ => $.collaboration.rejectedTitle) : t($ => $.collaboration.pendingTitle)}</h2>
    {result && <p role="status" className="text-body font-medium">{t($ => $.collaboration.outcomes[result.code])}</p>}
    {!result && <p className="text-body font-medium">{t($ => $.collaboration.actions[input.body.action])}</p>}
    {!refused && <p className="max-w-prose text-body text-muted-foreground">{result ? t($ => $.collaboration.receiptHint) : t($ => $.collaboration.pendingHint)}</p>}
    <dl className="grid min-w-0 gap-4 text-body sm:grid-cols-2">
      <div className="min-w-0"><dt className="text-caption text-muted-foreground">{t($ => $.collaboration.currentStatus)}</dt><dd>{labels.status(input.body.expectedStatus)}</dd></div>
      <div className="min-w-0"><dt className="text-caption text-muted-foreground">{t($ => $.collaboration.targetStatus)}</dt><dd>{labels.status(input.body.targetStatus)}</dd></div>
      <div className="min-w-0 sm:col-span-2"><dt className="text-caption text-muted-foreground">{t($ => $.collaboration.reason)}</dt><dd className="whitespace-pre-wrap">{input.body.reason}</dd></div>

    </dl>
    <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.collaboration.lifecycleNotice)}</p>
    <TechnicalDetails summary={t($ => $.collaboration.identifiers)} fields={[
      { label: t($ => $.collaboration.issueId), value: input.id },
      { label: t($ => $.collaboration.requestId), value: input.key },
      { label: t($ => $.collaboration.revision), value: String(input.body.expectedCollaborationRevision) },
      { label: t($ => $.collaboration.creator), value: input.creatorUserId },
      { label: t($ => $.collaboration.previousHandler), value: input.handlerUserId },
      { label: t($ => $.collaboration.handler), value: result?.handlerUserId ?? input.body.successorUserId ?? input.handlerUserId },
    ]} />
  </section>;
}
