"use client";

import type { AdminAlert } from "@multica/core/admin";
import { useT } from "../../i18n";

export function AlertSubject({ alert }: { alert: AdminAlert }) {
  const { t } = useT("admin");
  const { subjectKind } = alert;
  const kind = subjectKind === "unknown" ? t($ => $.identity.unknown) : t($ => $.audit.targetKinds[subjectKind]);
  const removed = alert.resolutionCode === "task_removed";
  const context = [kind, alert.subjectName, alert.subjectWorkspaceName, removed && t($ => $.identity.deleted)].filter(Boolean);
  // A task can have many attempts with the same business number.
  if (!alert.subjectName || alert.subjectKind === "task") context.push(alert.subjectId.slice(0, 8));
  return <>{context.join(" · ")}</>;
}
