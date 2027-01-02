"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { ApiError, errorCode } from "@multica/core/api";
import {
  adminRoles, type AdminRole, AdminUserOperationUncertainError, useAdminUserLookup, useAdminUserMutation,
  type AdminAccountAction, type AdminScope, type AdminUser, type AdminUserOperation,
} from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { TechnicalDetails } from "../technical-details";
import { operationHref } from "../operations/operation-receipt";
import { useAdminReasonField } from "../operations/reason-field";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";

export function AdminUserActionForm({ user, action, scope, stale = false, changed = false, onClose, onRefresh }: {
  user: AdminUser;
  action: AdminAccountAction | "role";
  scope: AdminScope;
  stale?: boolean;
  changed?: boolean;
  onClose(): void;
  onRefresh(): void;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const [key] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const [role, setRole] = useState<AdminRole | null>(user.platformRole === "unknown" ? null : user.platformRole);
  const mutation = useAdminUserMutation(scope);
  const [uncertain, setUncertain] = useState(false);
  const lookup = useAdminUserLookup(scope);
  const [receipt, setReceipt] = useState<AdminUserOperation | null>(null);
  const [feedback, setFeedback] = useState("");
  const [passwordMismatch, setPasswordMismatch] = useState(false);
  const [showTemporaryPasswords, setShowTemporaryPasswords] = useState(false);
  const passwordFieldsId = useId();
  const [conflict, setConflict] = useState(false);
  const working = mutation.isPending || lookup.isPending;
  const blocked = stale || changed || conflict;
  const reasonField = useAdminReasonField(t($ => $.users.reason), working || uncertain);
  const displayName = user.name.trim() || user.username || t($ => $.identity.unnamed);
  const isPasswordReset = action === "recover-password";
  const titles = { disable: t(($) => $.users.disable), restore: t(($) => $.users.restore), "recover-password": t(($) => $.users.recover), role: t(($) => $.users.roleAction) };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || working || blocked || user.platformRole === "unknown") return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const password = String(values.get("password") ?? "");
    const reason = reasonField.read();
    setFeedback("");
    if (!reason) return;
    if (isPasswordReset) {
      const count = Array.from(String(values.get("temporary_password") ?? "")).length;
      if (count < 6 || count > 128) {
        setFeedback(t($ => $.users.invalidTempPassword));
        const input = form.elements.namedItem("temporary_password");
        if (input instanceof HTMLElement) input.focus();
        return;
      }
    }
    if (isPasswordReset && values.get("temporary_password") !== values.get("confirm_temporary_password")) {
      setPasswordMismatch(true);
      const input = form.elements.namedItem("confirm_temporary_password");
      if (input instanceof HTMLElement) input.focus();
      return;
    }
    setPasswordMismatch(false);
    sending.current = true;
    try {
      let result: AdminUserOperation;
      if (action === "role") {
        result = await mutation.mutateAsync({ id: user.id, key: key, action, body: { role, expectedRole: user.platformRole, expectedAuthVersion: user.authVersion, reason, password } });
      } else {
        result = await mutation.mutateAsync({ id: user.id, key: key, action, body: {
          expectedAuthVersion: user.authVersion, reason, password,
          ...(action === "recover-password" ? { temporaryPassword: String(values.get("temporary_password") ?? ""), username: String(values.get("username") ?? "") || undefined } : {}),
        } });
      }
      setReceipt(result);
      setUncertain(false);
    } catch (error) {
      if (error instanceof AdminUserOperationUncertainError) {
        setUncertain(true);
        setFeedback(t(($) => $.users.uncertain));
      } else if (error instanceof ApiError && (errorCode(error) === "password_verification_failed" || errorCode(error) === "password_verification_stale")) {
        setFeedback(t(($) => $.users.passwordFailed));
      } else if (error instanceof ApiError && errorCode(error) === "account_remains_disabled") {
        setFeedback(t(($) => $.users.targetUnavailable));
      } else if (error instanceof ApiError && errorCode(error) === "username_taken") {
        setFeedback(t(($) => $.users.usernameTaken));
      } else if (error instanceof ApiError && (errorCode(error) === "invalid_username" || errorCode(error) === "username_required")) {
        setFeedback(t(($) => $.users.invalidUsername));
      } else if (error instanceof ApiError && errorCode(error) === "invalid_temporary_password") {
        setFeedback(t(($) => $.users.invalidTempPassword));
      } else if (error instanceof ApiError && error.status === 409) {
        setConflict(true);
        setFeedback(t(($) => $.users.conflict));
      } else {
        setFeedback(isPasswordReset ? t(($) => $.users.resetFailed) : t(($) => $.users.failed));
      }
    } finally {
      for (const name of ["password", "temporary_password", "confirm_temporary_password"]) {
        const input = form.elements.namedItem(name);
        if (input instanceof HTMLInputElement) input.value = "";
      }
      setShowTemporaryPasswords(false);
      mutation.reset();
      sending.current = false;
    }
  }
  async function check() {
    if (working || sending.current) return;
    try {
      const found = await lookup.mutateAsync(key);
      const expectedKind = action === "role" ? "user.role" : action === "recover-password" ? "user.password.recover" : `user.${action}`;
      if (found && found.targetId === user.id && found.kind === expectedKind) { setReceipt(found); setUncertain(false); onRefresh(); }
      else setFeedback(t(($) => $.users.notRecorded));
    } catch { setFeedback(t(($) => $.users.uncertain)); }
    finally { lookup.reset(); }
  }
  if (receipt) return (
    <section role="status" aria-live="polite" className="space-y-3 rounded-md border border-surface-border p-5">
      <h2 className="break-words font-medium">{titles[action]} · {displayName}</h2>
      <p className="font-medium">{receipt.state === "applied" ? isPasswordReset ? t(($) => $.users.resetSucceeded) : t(($) => $.users.succeeded) : t($ => $.operations.states[receipt.state])}</p>
      {isPasswordReset && receipt.state === "applied" && <>
        <p className="max-w-prose text-body text-muted-foreground">{t(($) => $.users.recoveryNotice)}</p>
        {user.status === "disabled" && <p className="max-w-prose text-body text-muted-foreground">{t(($) => $.users.resetDisabledNotice)}</p>}
      </>}
      <TechnicalDetails fields={[{ label: t($ => $.users.key), value: key }, { label: t($ => $.operations.operation), value: receipt.id }]} />
      {receipt.id && <AppLink className="inline-flex min-h-11 items-center text-body underline underline-offset-4"
        href={operationHref(receipt.id, "/admin/users", nav.searchParams)}>{t($ => $.operations.openReceipt)}</AppLink>}
      <p className="text-body text-muted-foreground">{t(($) => $.users.processNotice)}</p>
      <Button variant="outline" onClick={onClose}>{t(($) => $.users.close)}</Button>
    </section>
  );
  return (
    <section aria-labelledby="account-action-title" className="space-y-4 rounded-md border border-surface-border p-5">
      <h2 id="account-action-title" className="break-words text-body-lg font-semibold">{titles[action]}: {displayName}</h2>
      <p className="max-w-prose text-body text-muted-foreground">{action === "role" ? t(($) => $.users.roleNotice) : isPasswordReset ? t(($) => $.users.resetNotice) : t(($) => $.users.actionNotice)}</p>
      {isPasswordReset && <div className="max-w-prose space-y-2 text-body text-muted-foreground">
        <p>{t(($) => $.users.processNotice)}</p>
        {user.status === "disabled" && <p>{t(($) => $.users.resetDisabledNotice)}</p>}
        <p>{t(($) => $.users.recoveryNotice)}</p>
      </div>}
      <form onSubmit={submit} className="grid max-w-xl gap-4">
        {action === "role" && <div className="space-y-1">
          <label className="space-y-1 text-caption">{t($ => $.users.role)}
            <select name="role" value={role ?? ""} disabled={working || uncertain} aria-describedby={`${passwordFieldsId}-role`}
              onChange={event => {
                const value = event.target.value;
                const selected = adminRoles.find(option => option === value);
                if (!value || selected) setRole(selected ?? null);
              }}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-body focus-visible:outline-ring">
              <option value="">{t($ => $.users.roleRemove)}</option>
              {adminRoles.map(value => <option key={value} value={value}>{t($ => $.users.roles[value])}</option>)}
            </select>
          </label>
          <p id={`${passwordFieldsId}-role`} className="text-caption text-muted-foreground" aria-live="polite">
            {role ? t($ => $.users.roleScopes[role]) : t($ => $.users.roleScopes.none)}
          </p>
        </div>}
        {reasonField.field}
        {isPasswordReset && !user.username && <div className="space-y-1">
          <label className="space-y-1 text-caption">{t(($) => $.users.initialUsername)}<Input name="username" required minLength={3} maxLength={32} pattern="[A-Za-z0-9_]+" readOnly={working || uncertain} autoComplete="off" aria-describedby={`${passwordFieldsId}-username-hint`} /></label>
          <p id={`${passwordFieldsId}-username-hint`} className="text-caption text-muted-foreground">{t(($) => $.users.initialUsernameHint)}</p>
        </div>}
        {isPasswordReset && <div className="space-y-3">
          <div className="space-y-1">
            <label className="space-y-1 text-caption">{t(($) => $.users.tempPassword)}<Input key={String(blocked)} id={`${passwordFieldsId}-temporary`} name="temporary_password" type={showTemporaryPasswords ? "text" : "password"} required maxLength={256} disabled={working || blocked} autoComplete="new-password" aria-describedby={`${passwordFieldsId}-hint`} onChange={() => setPasswordMismatch(false)} /></label>
            <p id={`${passwordFieldsId}-hint`} className="text-caption text-muted-foreground">{t(($) => $.users.tempPasswordHint)}</p>
          </div>
          <div className="space-y-1">
            <label className="space-y-1 text-caption">{t(($) => $.users.confirmTempPassword)}<Input key={String(blocked)} id={`${passwordFieldsId}-confirmation`} name="confirm_temporary_password" type={showTemporaryPasswords ? "text" : "password"} required maxLength={256} disabled={working || blocked} autoComplete="new-password" aria-invalid={passwordMismatch || undefined} aria-describedby={passwordMismatch ? `${passwordFieldsId}-mismatch` : undefined} onChange={() => setPasswordMismatch(false)} /></label>
            {passwordMismatch && <p id={`${passwordFieldsId}-mismatch`} role="alert" className="text-caption text-destructive">{t(($) => $.users.tempPasswordMismatch)}</p>}
          </div>
          <Button type="button" variant="outline" disabled={working || blocked} aria-controls={`${passwordFieldsId}-temporary ${passwordFieldsId}-confirmation`} onClick={() => setShowTemporaryPasswords((shown) => !shown)}>{showTemporaryPasswords ? t(($) => $.users.hideTempPasswords) : t(($) => $.users.showTempPasswords)}</Button>
        </div>}
        <div className="space-y-1">
          <label className="space-y-1 text-caption">{isPasswordReset ? t(($) => $.users.adminPassword) : t(($) => $.users.password)}<Input key={String(blocked)} name="password" type="password" required maxLength={512} disabled={working || blocked} autoComplete="current-password" aria-describedby={isPasswordReset ? `${passwordFieldsId}-admin-hint` : undefined} /></label>
          {isPasswordReset && <p id={`${passwordFieldsId}-admin-hint`} className="text-caption text-muted-foreground">{t(($) => $.users.adminPasswordHint)}</p>}
        </div>
        {changed && !conflict && !uncertain && <p role="alert" className="text-body">{t($ => $.users.conflict)}</p>}
        {feedback && <p role="alert" className="text-body">{feedback}</p>}
        {uncertain && isPasswordReset && <p className="text-body text-muted-foreground">{t(($) => $.users.resetRetryNotice)}</p>}
        {uncertain && <TechnicalDetails fields={[{ value: key, label: t($ => $.users.key) }]} />}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={working || blocked}>{working ? t(($) => $.users.working) : isPasswordReset ? t(($) => $.users.recover) : t(($) => $.users.submit)}</Button>
          {uncertain && <Button type="button" variant="outline" disabled={working} onClick={() => void check()}>{t(($) => $.users.checkStatus)}</Button>}
          {(conflict || changed) && !uncertain && <Button type="button" variant="outline" onClick={() => { onRefresh(); onClose(); }}>{t(($) => $.users.refresh)}</Button>}
          <Button type="button" variant="ghost" disabled={working || uncertain} onClick={onClose}>{t(($) => $.users.cancel)}</Button>
        </div>
      </form>
    </section>
  );
}
