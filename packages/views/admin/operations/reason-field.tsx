"use client";

import { useId, useRef, useState } from "react";
import { adminReasonSchema } from "@multica/core/admin";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../../i18n";

export function useAdminReasonField(label: string, readOnly: boolean, initial = "") {
  const { t } = useT("admin");
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<"reasonRequired" | "reasonTooLong" | null>(null);

  function read() {
    const value = input.current?.value ?? "";
    const result = adminReasonSchema.safeParse(value);
    if (result.success) return result.data;
    setError(value.trim() ? "reasonTooLong" : "reasonRequired");
    input.current?.focus();
    return null;
  }
  const field = <div className="space-y-1">
    <label htmlFor={id} data-required="true" className="block text-caption">{label}</label>
    <Textarea id={id} ref={input} autoFocus name="reason" required defaultValue={initial} readOnly={readOnly}
      aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
      onChange={event => { if (error && adminReasonSchema.safeParse(event.target.value).success) setError(null); }} />
    {error && <p id={`${id}-error`} role="alert" className="text-caption text-destructive">{t($ => $.operations[error])}</p>}
  </div>;
  return { read, field };
}
