"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Lock } from "lucide-react";
import { useAuthStore, userAuthStatus } from "@multica/core/auth";
import { api, ApiError } from "@multica/core/api";
import { useConfigStore } from "@multica/core/config";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@multica/ui/components/ui/input-group";
import { Label } from "@multica/ui/components/ui/label";
import { Card, CardHeader, CardDescription, CardContent, CardFooter } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import type { LoginCredentialAdapter } from "./login-credential-adapter";
import { passwordErrorDetails } from "./password-error";

// Display-only sentinel rendered while a platform-encrypted password is armed.
// Real plaintext passwords never enter React state or the DOM on mount.
const SAVED_PASSWORD_SENTINEL = "\u2022".repeat(12);

function PasswordInput({
  id,
  disabled,
  visibilityLocked = false,
  visibilityLockedLabel,
  ...props
}: Omit<ComponentProps<typeof Input>, "type"> & {
  id: string;
  visibilityLocked?: boolean;
  visibilityLockedLabel?: string;
}) {
  const { t } = useT("auth");
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visibilityLocked) setVisible(false);
  }, [visibilityLocked]);

  const effectiveVisible = visibilityLocked ? false : visible;
  const visibilityLabel = visibilityLocked
    ? (visibilityLockedLabel ?? t(($) => $.password.saved_password_hidden))
    : effectiveVisible
      ? t(($) => $.password.hide)
      : t(($) => $.password.show);

  return <InputGroup className="h-11 border-muted-foreground/75 has-[[data-slot=input-group-control]:focus-visible]:border-foreground">
    <InputGroupInput {...props} className="h-full" id={id} disabled={disabled} type={effectiveVisible ? "text" : "password"} />
    <InputGroupAddon align="inline-end" className="p-0 has-[>button]:mr-0">
      <InputGroupButton
        type="button"
        size="icon-sm"
        className="size-11"
        aria-label={visibilityLabel}
        aria-describedby={`${id}-label`}
        aria-controls={id}
        aria-pressed={effectiveVisible}
        title={visibilityLabel}
        disabled={disabled || visibilityLocked}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!visibilityLocked) setVisible((value) => !value);
        }}
      >
        {effectiveVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </InputGroupButton>
    </InputGroupAddon>
  </InputGroup>;
}

export function PasswordForm({
  mode = "login",
  onSuccess,
  footer,
  logo,
  title: loginTitle,
  description: loginDescription,
  className,
  onTokenObtained,
  cliCallback,
  skipWorkspaceBootstrap = false,
  credentialAdapter,
}: {
  cliCallback?: {url: string; state: string};
  skipWorkspaceBootstrap?: boolean;
  mode?: "login" | "setup" | "change";
  onSuccess: () => void;
  footer?: ReactNode;
  logo?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  className?: string;
  onTokenObtained?: (meta?: { rememberMe?: boolean }) => void;
  credentialAdapter?: LoginCredentialAdapter;
}) {
  const { t } = useT("auth");
  const qc = useQueryClient();
  const [register, setRegister] = useState(false);
  const [username, setUsername] = useState("");
  const [name, setName] = useState(mode === "setup" ? useAuthStore.getState().user?.name ?? "" : "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmationTouched, setConfirmationTouched] = useState(false);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const [retryAfter, setRetryAfter] = useState(0);
  const [canRememberPassword, setCanRememberPassword] = useState(
    credentialAdapter?.kind === "desktop_password",
  );
  const [remember, setRemember] = useState(
    credentialAdapter?.kind === "web_session",
  );
  const [usingSavedPassword, setUsingSavedPassword] = useState(false);
  const [hasSavedCredential, setHasSavedCredential] = useState(false);
  const [savedStatusMessage, setSavedStatusMessage] = useState("");
  const [clearingSaved, setClearingSaved] = useState(false);
  const savedUsernameRef = useRef<string | null>(null);
  const userEditedUsernameRef = useRef(false);
  const userEditedPasswordRef = useRef(false);
  const userToggledRememberRef = useRef(false);
  const lastAdapterRef = useRef<LoginCredentialAdapter | undefined>(credentialAdapter);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = setTimeout(() => setRetryAfter((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [retryAfter]);

  useEffect(() => {
    if (mode !== "login") return;
    if (!credentialAdapter) {
      lastAdapterRef.current = undefined;
      savedUsernameRef.current = null;
      setCanRememberPassword(false);
      setHasSavedCredential(false);
      setUsingSavedPassword(false);
      setSavedStatusMessage("");
      return;
    }

    let cancelled = false;
    const adapterChanged = lastAdapterRef.current !== credentialAdapter;
    if (adapterChanged) {
      lastAdapterRef.current = credentialAdapter;
      userEditedUsernameRef.current = false;
      userEditedPasswordRef.current = false;
      userToggledRememberRef.current = false;
      savedUsernameRef.current = null;
      setUsername("");
      setPassword("");
      setUsingSavedPassword(false);
      setHasSavedCredential(false);
      setSavedStatusMessage("");
      setError("");
      setRemember(credentialAdapter.kind === "web_session");
      setCanRememberPassword(credentialAdapter.kind === "desktop_password");
    }

    void credentialAdapter
      .load()
      .then((result) => {
        if (cancelled) return;
        const canRemember =
          credentialAdapter.kind === "desktop_password" &&
          result.canRememberPassword === true;
        setCanRememberPassword(canRemember);

        if (!result.saved) {
          savedUsernameRef.current = null;
          setHasSavedCredential(false);
          setUsingSavedPassword(false);
          if (!userToggledRememberRef.current) {
            setRemember(credentialAdapter.kind === "web_session");
          }
          return;
        }

        const saved = result.saved;
        savedUsernameRef.current = saved.username;
        const hasSavedEntry = Boolean(saved.username) || saved.hasSavedPassword;
        setHasSavedCredential(
          credentialAdapter.kind === "desktop_password" && hasSavedEntry,
        );
        if (!userToggledRememberRef.current) {
          setRemember(saved.remembered);
        }
        if (!userEditedUsernameRef.current && saved.username) {
          setUsername(saved.username);
        }
        if (
          !userEditedPasswordRef.current &&
          !userEditedUsernameRef.current &&
          canRemember &&
          saved.hasSavedPassword
        ) {
          setUsingSavedPassword(true);
          setPassword("");
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (credentialAdapter.kind === "desktop_password") {
          setCanRememberPassword(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [credentialAdapter, mode]);

  const signup = useConfigStore((s) => s.passwordSignupAvailable);
  const passwordRememberMeSupported = useConfigStore((s) => s.passwordRememberMeSupported);
  const isRegistering = mode === "login" && register;
  const creating = isRegistering || mode === "setup";
  const showRememberRow = mode === "login" && !isRegistering && Boolean(credentialAdapter);
  const passwordsMismatch = isRegistering && password !== confirmPassword;
  const showConfirmationError = passwordsMismatch && confirmationTouched;
  const title = mode === "change" ? t(($) => $.password.change_title) : mode === "setup" ? t(($) => $.password.setup_title) : isRegistering ? t(($) => $.password.register_title) : t(($) => $.password.login);

  const rememberLabel =
    credentialAdapter?.kind === "web_session"
      ? t(($) => $.password.keep_signed_in)
      : canRememberPassword
        ? t(($) => $.password.remember_password)
        : t(($) => $.password.remember_username);

  const rememberHint = showRememberRow
    ? savedStatusMessage
      ? null
      : credentialAdapter?.kind === "desktop_password" && !canRememberPassword
        ? {
            text: t(($) => $.password.safe_storage_unavailable_hint),
            tone: "warning" as const,
          }
        : credentialAdapter?.kind === "desktop_password" && hasSavedCredential && !remember
          ? {
              text: t(($) => $.password.clear_on_login_hint),
              tone: "muted" as const,
            }
          : credentialAdapter?.kind === "web_session"
            ? {
                text: t(($) => $.password.web_remember_hint),
                tone: "muted" as const,
              }
            : null
    : null;

  function handleUsernameChange(nextValue: string) {
    userEditedUsernameRef.current = true;
    setSavedStatusMessage("");
    setUsername(nextValue);
    if (
      usingSavedPassword &&
      savedUsernameRef.current !== null &&
      nextValue.trim().toLowerCase() !== savedUsernameRef.current.trim().toLowerCase()
    ) {
      setUsingSavedPassword(false);
      setPassword("");
    }
  }

  function handlePasswordChange(nextValue: string) {
    userEditedPasswordRef.current = true;
    setSavedStatusMessage("");
    if (usingSavedPassword) {
      setUsingSavedPassword(false);
      // Strip any sentinel characters left if focus selection did not replace all of them
      // (including appending, prepending, backspacing, or inserting into the middle).
      let stripped = nextValue;
      if (nextValue.startsWith(SAVED_PASSWORD_SENTINEL)) {
        stripped = nextValue.slice(SAVED_PASSWORD_SENTINEL.length);
      } else if (nextValue.endsWith(SAVED_PASSWORD_SENTINEL)) {
        stripped = nextValue.slice(0, -SAVED_PASSWORD_SENTINEL.length);
      } else if ([...nextValue].every((ch) => ch === "\u2022")) {
        stripped = "";
      } else if (
        nextValue.startsWith("\u2022") &&
        nextValue.endsWith("\u2022") &&
        [...nextValue].filter((ch) => ch === "\u2022").length >= SAVED_PASSWORD_SENTINEL.length - 1
      ) {
        stripped = nextValue.replace(/^\u2022+|\u2022+$/g, "");
      }
      setPassword(stripped);
      return;
    }
    setPassword(nextValue);
  }

  async function handleClearSaved() {
    if (!credentialAdapter || pending.current || clearingSaved) return;
    setClearingSaved(true);
    setError("");
    try {
      await credentialAdapter.clear();
      savedUsernameRef.current = null;
      userEditedPasswordRef.current = true;
      userToggledRememberRef.current = true;
      setHasSavedCredential(false);
      setUsingSavedPassword(false);
      setPassword("");
      setRemember(false);
      setSavedStatusMessage(t(($) => $.password.saved_cleared));
    } catch {
      setError(t(($) => $.password.request_failed));
    } finally {
      setClearingSaved(false);
    }
  }

  async function logout() {
    if (pending.current) return;
    pending.current = true; setLoading(true); setError("");
    try { await useAuthStore.getState().logout(); }
    catch { setError(t(($) => $.password.request_failed)); }
    finally { pending.current = false; setLoading(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current || retryAfter > 0 || clearingSaved) return;
    if (passwordsMismatch) {
      setConfirmationTouched(true);
      confirmationRef.current?.focus();
      return;
    }
    pending.current = true;
    setLoading(true); setError(""); setSavedStatusMessage("");
    let effectivePassword = password;
    try {
      const isPasswordLogin = mode === "login" && !isRegistering;
      if (isPasswordLogin && usingSavedPassword) {
        let resolved: string | null = null;
        try {
          resolved = credentialAdapter?.resolveSavedPassword
            ? await credentialAdapter.resolveSavedPassword(username)
            : null;
        } catch {
          resolved = null;
        }
        if (!resolved) {
          setUsingSavedPassword(false);
          setPassword("");
          setError(t(($) => $.password.saved_password_unavailable));
          return;
        }
        effectivePassword = resolved;
      }

      const store = useAuthStore.getState();
      const loginOptions =
        isPasswordLogin && credentialAdapter && passwordRememberMeSupported === true
          ? { rememberMe: remember }
          : undefined;
      const user = mode === "change" ? await store.changePassword(current, effectivePassword)
        : mode === "setup" ? await store.setupPassword(username, effectivePassword, name)
        : isRegistering ? await store.registerPassword(username, effectivePassword, name)
        : loginOptions !== undefined
          ? await store.loginWithPassword(username, effectivePassword, loginOptions)
          : await store.loginWithPassword(username, effectivePassword);

      if (isPasswordLogin && credentialAdapter) {
        try {
          await credentialAdapter.saveOnLogin({
            username: user.username || username.trim(),
            password: effectivePassword,
            remember,
          });
        } catch {
          // Best-effort local persistence must never block an authenticated login.
        }
      } else if (mode === "change" && credentialAdapter?.syncPasswordIfSaved) {
        const targetUsername = user.username || store.user?.username || "";
        if (targetUsername) {
          try {
            await credentialAdapter.syncPasswordIfSaved({
              username: targetUsername,
              password: effectivePassword,
            });
          } catch {
            // Best-effort sync must never block a completed password change.
          }
        }
      }

      setPassword(""); setConfirmPassword(""); setConfirmationTouched(false); setCurrent(""); setUsingSavedPassword(false);
      if (isPasswordLogin && credentialAdapter) {
        onTokenObtained?.({ rememberMe: remember });
      } else {
        onTokenObtained?.();
      }
      if (userAuthStatus(user) !== "authenticated") return;
      if (cliCallback) {
        const { token } = await api.issueCliToken();
        const url = new URL(cliCallback.url);
        url.searchParams.set("token", token);
        url.searchParams.set("state", cliCallback.state);
        window.location.href = url.toString();
        return;
      }
      if (!skipWorkspaceBootstrap) {
        const list = await api.listWorkspaces();
        qc.setQueryData(workspaceKeys.list(), list);
      }
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError && err.retryAfterSeconds) setRetryAfter(err.retryAfterSeconds);
      const detail = passwordErrorDetails(err, { username, name, password: effectivePassword, registering: isRegistering });
      setError(t(($) => $.password[detail.key], { length: detail.length }));
    } finally { pending.current = false; setLoading(false); }
  }

  return <div className={cn("flex min-h-svh flex-col items-center overflow-y-auto px-4 py-6", className)}>
    <Card className="my-auto w-full max-w-sm shrink-0 gap-5 py-6">
      <CardHeader className="gap-2 px-6 text-center">
        {logo && <div className="mx-auto mb-2">{logo}</div>}
        <h1 className="font-heading text-display-sm font-medium [overflow-wrap:anywhere]">{mode === "login" && !isRegistering ? loginTitle ?? title : title}</h1>
        <CardDescription>{mode === "setup" ? t(($) => $.password.setup_description) : mode === "change" ? t(($) => $.password.change_description) : isRegistering ? t(($) => $.password.register_description) : loginDescription ?? t(($) => $.password.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 px-6">
        <form id="password-form" onSubmit={submit} className="space-y-4" aria-busy={loading}>
          {mode !== "change" && <div className="space-y-2">
            <Label htmlFor="password-username" required>{t(($) => $.password.username)}</Label>
            <Input id="password-username" className="h-11 border-muted-foreground/75 focus-visible:border-foreground" autoComplete="username" value={username} onChange={(e) => handleUsernameChange(e.target.value)} required autoCapitalize="none" spellCheck={false} aria-describedby={creating ? "username-help" : undefined} disabled={loading} />
            {creating && <p id="username-help" className="text-caption text-muted-foreground">{t(($) => $.password.username_help)}</p>}
          </div>}
          {creating && <div className="space-y-2">
            <Label htmlFor="password-name" required>{t(($) => $.password.name)}</Label>
            <Input id="password-name" className="h-11 border-muted-foreground/75 focus-visible:border-foreground" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required disabled={loading} aria-describedby="name-help" />
            <p id="name-help" className="text-caption text-muted-foreground">{t(($) => $.password.name_help)}</p>
          </div>}
          {mode === "change" && <div className="space-y-2">
            <Label id="password-current-label" htmlFor="password-current" required>{t(($) => $.password.current)}</Label>
            <PasswordInput id="password-current" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required disabled={loading} />
          </div>}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label id="password-value-label" htmlFor="password-value" required>{mode === "change" ? t(($) => $.password.new_password) : t(($) => $.password.password)}</Label>
              {mode === "login" && !isRegistering && usingSavedPassword && (
                <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                  <Lock aria-hidden="true" className="size-3" />
                  {t(($) => $.password.saved_badge)}
                </span>
              )}
            </div>
            <PasswordInput
              key={isRegistering ? "register" : mode}
              id="password-value"
              autoComplete={creating || mode === "change" ? "new-password" : "current-password"}
              value={mode === "login" && !isRegistering && usingSavedPassword ? SAVED_PASSWORD_SENTINEL : password}
              onChange={(e) => handlePasswordChange(e.target.value)}
              onFocus={(e) => {
                if (mode === "login" && !isRegistering && usingSavedPassword) {
                  e.currentTarget.select();
                }
              }}
              required
              disabled={loading}
              visibilityLocked={mode === "login" && !isRegistering && usingSavedPassword}
              aria-describedby={[creating || mode === "change" ? "password-help" : "", error ? "password-error" : ""].filter(Boolean).join(" ") || undefined}
            />
            {(creating || mode === "change") && <p id="password-help" className="text-caption text-muted-foreground">{t(($) => $.password.password_help)}</p>}
          </div>
          {showRememberRow && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="password-remember"
                  className="flex min-h-7 cursor-pointer items-center gap-2 text-body font-normal text-foreground pointer-coarse:min-h-11"
                >
                  <Checkbox
                    id="password-remember"
                    checked={remember}
                    disabled={loading || clearingSaved}
                    aria-describedby={rememberHint ? "password-remember-hint" : undefined}
                    onCheckedChange={(checked) => {
                      userToggledRememberRef.current = true;
                      setSavedStatusMessage("");
                      setRemember(checked === true);
                    }}
                  />
                  <span>{rememberLabel}</span>
                </Label>
                {credentialAdapter?.kind === "desktop_password" && hasSavedCredential && (
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => void handleClearSaved()}
                    disabled={loading || clearingSaved}
                    className="h-auto min-h-7 shrink-0 px-1 text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
                  >
                    {t(($) => $.password.clear_saved)}
                  </Button>
                )}
              </div>
              {savedStatusMessage && (
                <p role="status" className="text-caption text-muted-foreground">
                  {savedStatusMessage}
                </p>
              )}
              {rememberHint && (
                <p
                  id="password-remember-hint"
                  className={cn(
                    "text-caption",
                    rememberHint.tone === "warning"
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {rememberHint.text}
                </p>
              )}
            </div>
          )}
          {isRegistering && <div className="space-y-2">
            <Label id="password-confirm-label" htmlFor="password-confirm" required>{t(($) => $.password.confirm_password)}</Label>
            <PasswordInput
              ref={confirmationRef}
              id="password-confirm"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              onBlur={() => setConfirmationTouched(true)}
              required
              disabled={loading}
              aria-invalid={showConfirmationError || undefined}
              aria-describedby={showConfirmationError ? "password-confirm-error" : undefined}
            />
            {/* Reserve the wrapped message's space so blur validation cannot move Submit between pointer down and up. */}
            <p
              id="password-confirm-error"
              role={showConfirmationError ? "alert" : undefined}
              aria-hidden={!showConfirmationError}
              className={cn("text-body text-destructive", !showConfirmationError && "invisible")}
            >{t(($) => $.password.passwords_mismatch)}</p>
          </div>}
          {error && <p id="password-error" role="alert" className="text-body text-destructive">{error}</p>}
          <Button type="submit" className="min-h-11 w-full whitespace-normal" disabled={loading || clearingSaved || retryAfter > 0}>{retryAfter > 0 ? t(($) => $.password.retry_after, { seconds: retryAfter }) : loading ? t(($) => $.password.submitting) : isRegistering ? t(($) => $.password.register) : title}</Button>
        </form>
        <div className="flex flex-col items-center gap-1 text-center">
          {mode === "login" ? <>
            {signup && <Button variant="link" className="min-h-11 whitespace-normal" disabled={loading} onClick={() => {setRegister(!register);setPassword("");setConfirmPassword("");setConfirmationTouched(false);setUsingSavedPassword(false);setSavedStatusMessage("");setError("");}}>{isRegistering ? t(($) => $.password.back_to_login) : t(($) => $.password.register_title)}</Button>}
            {!isRegistering && <p className="text-caption text-muted-foreground">{t(($) => $.password.recovery)}</p>}
          </> : <Button variant="link" className="min-h-11" disabled={loading} onClick={logout}>{t(($) => $.password.logout)}</Button>}
        </div>
      </CardContent>
      {footer && <CardFooter className="px-6">{footer}</CardFooter>}
    </Card>
  </div>;
}
