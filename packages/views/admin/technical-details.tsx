"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { copyText } from "@multica/ui/lib/clipboard";
import { useT } from "../i18n";

type CopyLabels = { copyLabel?: string; copiedLabel?: string; failedLabel?: string };
type Field = CopyLabels & { label: string; value?: string | null };

/** Only pass metadata the current response already authorizes. */
export function CopyableValue({ value, label, copyLabel, copiedLabel, failedLabel }: CopyLabels & { value: string; label?: string }) {
  const { t } = useT("admin");
  const [result, setResult] = useState<{ value: string; ok: boolean }>();
  return <span className="block min-w-0 space-y-1 text-caption">
    <span className="block select-all break-all">{value}</span>
    <Button type="button" variant="ghost" size="sm" onClick={async () => {
      const ok = await copyText(value).catch(() => false);
      setResult({ value, ok });
    }}>{copyLabel ?? t($ => $.identity.copy, { label: label ?? "ID" })}</Button>
    {result?.value === value && <span className="block" role={result.ok ? "status" : "alert"}>
      {result.ok ? copiedLabel ?? t($ => $.identity.copied) : failedLabel ?? t($ => $.identity.copyFailed)}
    </span>}
  </span>;
}

export function TechnicalDetails({ fields, summary, children }: { fields: Field[]; summary?: string; children?: ReactNode }) {
  const { t } = useT("admin");
  if (!children && !fields.some(field => field.value)) return null;
  return <details className="min-w-0 whitespace-normal text-caption">
    <summary className="w-fit cursor-pointer py-1 text-muted-foreground">{summary ?? t($ => $.identity.details)}</summary>
    <dl className="grid min-w-0 gap-2 py-2">
      {fields.map(field => field.value && <div key={field.label} className="min-w-0">
        <dt className="text-muted-foreground">{field.label}</dt>
        <dd><CopyableValue {...field} value={field.value} /></dd>
      </div>)}
    </dl>
    {children}
  </details>;
}

export function TechnicalId({ value, label = "ID", ...labels }: CopyLabels & { value: string; label?: string }) {
  return <TechnicalDetails summary={label} fields={[{ label, value, ...labels }]} />;
}
