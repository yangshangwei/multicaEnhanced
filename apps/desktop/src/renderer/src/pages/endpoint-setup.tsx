import { useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, AlertDescription } from "@multica/ui/components/ui/alert";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { DragStrip } from "@multica/views/platform/drag-strip";
import { SettingsCard } from "@multica/views/settings/layout";
import enAuth from "@multica/views/locales/en/auth.json";
import zhHansAuth from "@multica/views/locales/zh-Hans/auth.json";
import type { SupportedLocale } from "@multica/core/i18n";
import { CheckCircle2, Loader2, Server, XCircle } from "lucide-react";

interface Copy {
  title: string;
  description: string;
  address: string;
  placeholder: string;
  test: string;
  testing: string;
  save: string;
  saving: string;
  required: string;
  invalid: string;
  connected: (ms: number) => string;
  failed: (message: string) => string;
  saveFailed: string;
  changed: string;
  networkError: string;
}

const AUTH_LOCALES = {
  en: enAuth,
  "zh-Hans": zhHansAuth,
} as const;

function copyForLocale(locale: string): Copy {
  const key: SupportedLocale = locale.startsWith("zh") ? "zh-Hans" : "en";
  const translated = AUTH_LOCALES[key].desktop.runtime_config;
  return {
    title: translated.title,
    description: translated.description,
    address: translated.address,
    placeholder: translated.address_placeholder,
    test: translated.test,
    testing: translated.testing,
    save: translated.save,
    saving: translated.saving,
    required: translated.required,
    invalid: translated.invalid,
    connected: (ms) => translated.success.replace("{{latency}}", String(ms)),
    failed: (message) => translated.test_error.replace("{{message}}", message),
    saveFailed: translated.saved_error,
    changed: translated.changed,
    networkError: translated.network_error,
  };
}

function validate(value: string, required: string, invalid: string): string | null {
  if (!value.trim()) return required;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:" || url.username || url.password) return invalid;
    return null;
  } catch { return invalid; }
}

export function DesktopEndpointSetupPage({
  initialError,
  initialApiUrl,
  embedded = false,
  variant = "standalone",
  secondaryAction,
  notice,
  saveLabel,
  locale,
}: {
  initialError?: string;
  initialApiUrl?: string;
  embedded?: boolean;
  variant?: "standalone" | "settings";
  notice?: ReactNode;
  saveLabel?: string;
  locale?: string;
  /** Rendered under the Test/Save row, inside the same centred column. The
   *  login page's "back to sign-in" lives here rather than as a sibling below
   *  this component: `embedded` claims the full height of its container, so a
   *  sibling would sit below the fold with nothing hinting it is there. */
  secondaryAction?: ReactNode;
}) {
  const t = useMemo(() => copyForLocale(locale ?? window.desktopAPI.systemLocale), [locale]);
  const initialAddress = initialApiUrl ?? "";
  const [address, setAddress] = useState(initialAddress);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: "success" | "failure"; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const testGeneration = useRef(0);
  const [needsRetest, setNeedsRetest] = useState(false);

  const editAddress = (value: string) => {
    if (testGeneration.current > 0) {
      // Invalidate even when the user edits A → B → A during a pending test.
      testGeneration.current++;
      setNeedsRetest(true);
    }
    setAddress(value);
    setError(null);
    setStatus(null);
    setTesting(false);
  };

  const onTest = async () => {
    const validation = validate(address, t.required, t.invalid);
    setError(validation); setStatus(null);
    if (validation) return;
    const generation = ++testGeneration.current;
    setTesting(true);
    setNeedsRetest(false);
    try {
      const result = await window.desktopAPI.testRuntimeConfig(address);
      if (generation !== testGeneration.current) return;
      setStatus(result.ok ? { kind: "success", message: t.connected(result.latencyMs) } : { kind: "failure", message: t.failed(result.message) });
    } catch {
      if (generation === testGeneration.current) setStatus({ kind: "failure", message: t.failed(t.networkError) });
    } finally {
      if (generation === testGeneration.current) setTesting(false);
    }
  };
  const onSave = async () => {
    const validation = validate(address, t.required, t.invalid);
    setError(validation); if (validation) return;
    setSaving(true);
    try {
      const result = await window.desktopAPI.saveRuntimeConfig({ apiUrl: address });
      if (!result.ok) setStatus({ kind: "failure", message: result.message || t.saveFailed });
    } catch { setStatus({ kind: "failure", message: t.saveFailed }); }
    finally { setSaving(false); }
  };

  if (variant === "settings") {
    return (
      <SettingsCard>
        <div className="space-y-4 p-4">
          {initialError && <Alert variant="destructive"><XCircle /><AlertDescription>{initialError}</AlertDescription></Alert>}
          {notice && <Alert><AlertDescription>{notice}</AlertDescription></Alert>}
          <div className="max-w-lg space-y-2">
            <Label htmlFor="runtime-address" required>{t.address}</Label>
            <div className="relative">
              <Server className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input id="runtime-address" required className="pl-9" value={address} onBlur={() => setError(validate(address, t.required, t.invalid))} disabled={saving} onChange={(e) => editAddress(e.target.value)} placeholder={t.placeholder} aria-invalid={Boolean(error)} aria-describedby={error ? "runtime-address-error" : undefined} />
            </div>
            {error && <p id="runtime-address-error" role="alert" className="text-caption text-destructive">{error}</p>}
            {needsRetest && !status && !error && <p role="status" className="text-caption text-muted-foreground">{t.changed}</p>}
          </div>
          {status && <Alert className="max-w-lg" variant={status.kind === "failure" ? "destructive" : "default"}>{status.kind === "success" ? <CheckCircle2 className="text-success" /> : <XCircle />}<AlertDescription>{status.message}</AlertDescription></Alert>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={testing || saving} onClick={() => void onTest()}>{testing && <Loader2 className="motion-safe:animate-spin" />}{testing ? t.testing : t.test}</Button>
            <Button type="button" size="sm" disabled={testing || saving || Boolean(error) || Boolean(validate(address, t.required, t.invalid))} onClick={() => void onSave()}>{saving && <Loader2 className="motion-safe:animate-spin" />}{saving ? t.saving : saveLabel ?? t.save}</Button>
          </div>
          {secondaryAction && <div>{secondaryAction}</div>}
        </div>
      </SettingsCard>
    );
  }

  return <div className={`flex ${embedded ? "min-h-full" : "h-screen"} flex-col bg-background text-foreground`}>
    {!embedded && <DragStrip />}
    <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-8 sm:px-8">
      <section className="my-auto w-full max-w-md shrink-0 self-center">
        <div className="mb-8 text-center"><MulticaIcon bordered size="lg" /><h1 className="mt-5 text-title font-semibold">{t.title}</h1><p className="mt-2 text-body text-muted-foreground">{t.description}</p></div>
        {initialError && <Alert variant="destructive" className="mb-5"><XCircle /><AlertDescription>{initialError}</AlertDescription></Alert>}
        {notice && <Alert className="mb-5"><AlertDescription>{notice}</AlertDescription></Alert>}
        <div className="space-y-2"><Label htmlFor="runtime-address" required>{t.address}</Label><div className="relative"><Server className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" /><Input id="runtime-address" required className="pl-9" value={address} onBlur={() => setError(validate(address, t.required, t.invalid))} disabled={saving} onChange={(e) => editAddress(e.target.value)} placeholder={t.placeholder} aria-invalid={Boolean(error)} aria-describedby={error ? "runtime-address-error" : undefined} /></div>{error && <p id="runtime-address-error" role="alert" className="text-caption text-destructive">{error}</p>}</div>
        {needsRetest && !status && !error && <p role="status" className="mt-2 text-caption text-muted-foreground">{t.changed}</p>}
        {status && <Alert className="mt-4" variant={status.kind === "failure" ? "destructive" : "default"}>{status.kind === "success" ? <CheckCircle2 className="text-success" /> : <XCircle />}<AlertDescription>{status.message}</AlertDescription></Alert>}
        <div className="mt-6 flex flex-wrap gap-2"><Button type="button" variant="outline" className="h-auto min-h-9 min-w-0 flex-1 whitespace-normal py-2" disabled={testing || saving} onClick={() => void onTest()}>{testing && <Loader2 className="motion-safe:animate-spin" />}{testing ? t.testing : t.test}</Button><Button type="button" className="h-auto min-h-9 min-w-0 flex-1 whitespace-normal py-2" disabled={testing || saving || Boolean(error) || Boolean(validate(address, t.required, t.invalid))} onClick={() => void onSave()}>{saving && <Loader2 className="motion-safe:animate-spin" />}{saving ? t.saving : saveLabel ?? t.save}</Button></div>
        {secondaryAction && <div className="mt-3">{secondaryAction}</div>}
      </section>
    </main>
  </div>;
}
