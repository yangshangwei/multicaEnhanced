import { useEffect, useId, useState } from "react";
import { Activity, ArrowDown, ArrowRight, ArrowUp, CheckCircle2, Plus, RefreshCw, RotateCcw, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api, type AIAssistServerPolicyResponse } from "@multica/core/api";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "@multica/views/i18n";
import { DesktopSettingsReadFeedback } from "./desktop-settings-read-feedback";
import {
  SettingsCard,
  SettingsSection,
  SettingsTab,
  type SettingsIntroductionProps,
} from "@multica/views/settings";
import {
  AI_ASSIST_SERVER_PROVIDER_ID,
  DEFAULT_AI_ASSIST_BOUNDARY_POLICY,
  evaluateProviderPolicy,
  type AIAssistConfigSnapshot,
  type AIAssistFeature,
  type AIAssistHealthSnapshot,
  type AIAssistProviderHealth,
  type AIAssistProviderInput,
  type AIAssistProviderKind,
  type AIAssistProviderPublic,
  type AIAssistSourceMode,
  type AIAssistTestResult,
} from "../../../shared/ai-assist";

const SOURCE_MODES: readonly AIAssistSourceMode[] = ["server", "local", "auto"];
const FEATURES: readonly AIAssistFeature[] = ["prepare_draft", "optimize_description", "recommend_creators"];

interface ProviderFormState {
  id?: string;
  name: string;
  kind: AIAssistProviderKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
  hasExistingKey: boolean;
  apiKeyMask: string | null;
  timeoutSec: number;
  maxRetries: number;
  supportsStreaming: boolean;
  enabled: boolean;
}

function createEmptyForm(): ProviderFormState {
  return {
    name: "",
    kind: "openai_compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "",
    apiKey: "",
    clearApiKey: false,
    hasExistingKey: false,
    apiKeyMask: null,
    timeoutSec: 45,
    maxRetries: 1,
    supportsStreaming: true,
    enabled: true,
  };
}

function providerToForm(provider: AIAssistProviderPublic): ProviderFormState {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: "",
    clearApiKey: false,
    hasExistingKey: provider.hasApiKey,
    apiKeyMask: provider.apiKeyMask,
    timeoutSec: provider.timeoutSec,
    maxRetries: provider.maxRetries,
    supportsStreaming: provider.supportsStreaming,
    enabled: provider.enabled,
  };
}

export function AIServicesSettingsTab(props: SettingsIntroductionProps) {
  const wsId = useOptionalWorkspaceId();
  return <AIServicesSettingsContent key={wsId ?? "account"} wsId={wsId} {...props} />;
}

function AIServicesSettingsContent({ wsId, introduction }: SettingsIntroductionProps & { wsId: string | undefined }) {
  const { t } = useT("settings");
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [healthFailed, setHealthFailed] = useState(false);
  const [snapshot, setSnapshot] = useState<AIAssistConfigSnapshot | null>(null);
  const [health, setHealth] = useState<AIAssistHealthSnapshot | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [serverPolicy, setServerPolicy] = useState<AIAssistServerPolicyResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<ProviderFormState | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, AIAssistTestResult>>({});
  const [formTestResult, setFormTestResult] = useState<AIAssistTestResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);

  const policy = serverPolicy?.policy ?? DEFAULT_AI_ASSIST_BOUNDARY_POLICY;

  useEffect(() => {
    let active = true;
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge) return;
    void bridge.getState().then(
      (snap) => {
        if (active) setSnapshot((current) => current && current.revision >= snap.revision ? current : snap);
      },
      () => { if (active) setReadFailed(true); },
    );
    void bridge.getHealth().then(
      (snap) => {
        if (active) setHealth((current) => current && current.revision >= snap.revision ? current : snap);
      },
      () => { if (active) setHealthFailed(true); },
    );
    const unsub = bridge.onStateChange((snap) => {
      if (active) setSnapshot(snap);
    });
    const unsubHealth = bridge.onHealthChange((snap) => {
      if (active) setHealth(snap);
    });
    return () => {
      active = false;
      unsub();
      unsubHealth();
    };
  }, [attempt]);

  const hasOpenCircuit = Object.values(health?.providers ?? {}).some(
    (entry) => entry.state === "open" && entry.openUntil !== null && entry.openUntil > nowMs,
  );
  useEffect(() => {
    if (!hasOpenCircuit) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasOpenCircuit]);

  const resetCircuit = async (providerId: string, name: string) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || resettingId) return;
    setResettingId(providerId);
    try {
      const next = await bridge.resetCircuit(providerId);
      setHealth(next);
      toast.success(t(($) => $.desktop.ai_services.health_recovered, { name }));
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    } finally {
      setResettingId(null);
    }
  };

  useEffect(() => {
    if (!wsId) return;
    const controller = new AbortController();
    void api.getAIAssistPolicy({ workspaceId: wsId, signal: controller.signal })
      .then((res) => { if (!controller.signal.aborted) setServerPolicy(res); })
      .catch(() => { if (!controller.signal.aborted) setReadFailed(true); });
    return () => controller.abort();
  }, [wsId, attempt]);

  function retryRead() {
    setReadFailed(false);
    setHealthFailed(false);
    setAttempt((n) => n + 1);
  }

  const updateMode = async (mode: AIAssistSourceMode) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || saving) return;
    setSaving(true);
    try {
      const next = await bridge.updateConfig({ mode });
      setSnapshot(next);
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    } finally {
      setSaving(false);
    }
  };

  const updateFeatureAssignment = async (feature: AIAssistFeature, providerId: string) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || saving) return;
    setSaving(true);
    try {
      const next = await bridge.updateConfig({
        featureAssignments: { [feature]: providerId || null },
      });
      setSnapshot(next);
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    } finally {
      setSaving(false);
    }
  };

  const moveProvider = async (index: number, delta: -1 | 1) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || !snapshot) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= snapshot.providers.length) return;
    const ids = snapshot.providers.map((item) => item.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIdx, 0, moved!);
    try {
      const next = await bridge.reorderProviders(ids);
      setSnapshot(next);
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    }
  };

  const toggleProviderEnabled = async (provider: AIAssistProviderPublic) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge) return;
    try {
      const next = await bridge.upsertProvider({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        model: provider.model,
        enabled: !provider.enabled,
        priority: provider.priority,
        timeoutSec: provider.timeoutSec,
        maxRetries: provider.maxRetries,
        supportsStreaming: provider.supportsStreaming,
      });
      setSnapshot(next);
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    }
  };

  const removeProvider = async (providerId: string) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge) return;
    try {
      const next = await bridge.deleteProvider(providerId);
      setSnapshot(next);
    } catch {
      toast.error(t(($) => $.desktop.ai_services.save_failed));
    }
  };

  const testSavedProvider = async (provider: AIAssistProviderPublic) => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge) return;
    setTestingId(provider.id);
    try {
      const result = await bridge.testProvider({ providerId: provider.id, policy });
      setTestResults((prev) => ({ ...prev, [provider.id]: result }));
    } finally {
      setTestingId(null);
    }
  };

  const fetchModelsForForm = async () => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || !form?.baseUrl.trim()) return;
    setFetchingModels(true);
    try {
      const res = await bridge.listModels({
        providerId: form.id,
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || undefined,
        policy,
      });
      if (res.ok) {
        setAvailableModels(res.models);
        if (!form.model && res.models[0]) {
          setForm((prev) => (prev ? { ...prev, model: res.models[0]! } : prev));
        }
      } else {
        toast.error(res.errorMessage ?? t(($) => $.desktop.ai_services.save_failed));
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const testFormConnection = async () => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || !form?.baseUrl.trim() || !form.model.trim()) return;
    setTestingId("form");
    try {
      const result = await bridge.testProvider({
        providerId: form.id,
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        apiKey: form.apiKey.trim() || undefined,
        supportsStreaming: form.supportsStreaming,
        policy,
      });
      setFormTestResult(result);
    } finally {
      setTestingId(null);
    }
  };

  const saveForm = async () => {
    const bridge = window.desktopAPI?.aiAssist;
    if (!bridge || !form) return;
    setSaving(true);
    try {
      const input: AIAssistProviderInput = {
        id: form.id,
        name: form.name.trim(),
        kind: form.kind,
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        apiKey: form.apiKey.trim() || undefined,
        clearApiKey: form.clearApiKey,
        timeoutSec: form.timeoutSec,
        maxRetries: form.maxRetries,
        supportsStreaming: form.supportsStreaming,
        enabled: form.enabled,
      };
      const next = await bridge.upsertProvider(input);
      setSnapshot(next);
      setForm(null);
      setFormTestResult(null);
      setAvailableModels([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t(($) => $.desktop.ai_services.save_failed));
    } finally {
      setSaving(false);
    }
  };

  if (!snapshot || (wsId && !serverPolicy)) return (
    <SettingsTab introduction={introduction}
      title={t(($) => $.desktop.ai_services.title)}
      description={t(($) => $.desktop.ai_services.description)}
    >
      <DesktopSettingsReadFeedback
        label={t(($) => $.desktop.tabs.ai_services)}
        failed={readFailed || !window.desktopAPI?.aiAssist}
        retry={retryRead}
      />
    </SettingsTab>
  );

  const modeLabel = (mode: AIAssistSourceMode) => {
    if (mode === "local") return t(($) => $.desktop.ai_services.mode_local);
    if (mode === "auto") return t(($) => $.desktop.ai_services.mode_auto);
    return t(($) => $.desktop.ai_services.mode_server);
  };

  const modeHint = (mode: AIAssistSourceMode) => {
    if (mode === "local") return t(($) => $.desktop.ai_services.mode_local_hint);
    if (mode === "auto") return t(($) => $.desktop.ai_services.mode_auto_hint);
    return t(($) => $.desktop.ai_services.mode_server_hint);
  };

  const featureLabel = (feature: AIAssistFeature) => {
    if (feature === "prepare_draft") return t(($) => $.desktop.ai_services.feature_prepare_draft);
    if (feature === "optimize_description") return t(($) => $.desktop.ai_services.feature_optimize_description);
    return t(($) => $.desktop.ai_services.feature_recommend_creators);
  };

  return (
    <SettingsTab
      introduction={introduction}
      title={t(($) => $.desktop.ai_services.title)}
      description={t(($) => $.desktop.ai_services.description)}
    >
      {serverPolicy && (
        <SettingsCard className="p-4">
          <div className="flex items-start gap-2.5">
            <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
            <div className="min-w-0 space-y-1 text-caption">
              <p className="font-medium text-foreground">{t(($) => $.desktop.ai_services.policy_title)}</p>
              <p className="text-muted-foreground">
                {serverPolicy.server_enabled === true
                  ? t(($) => $.desktop.ai_services.policy_server_enabled)
                  : t(($) => $.desktop.ai_services.policy_server_disabled)}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                <span>
                  {policy.allow_local_models
                    ? t(($) => $.desktop.ai_services.policy_local_allowed)
                    : t(($) => $.desktop.ai_services.policy_local_blocked)}
                </span>
                <span>
                  {policy.allow_external_models
                    ? policy.allowed_external_hosts.length > 0
                      ? t(($) => $.desktop.ai_services.policy_external_whitelist, {
                          hosts: policy.allowed_external_hosts.join(", "),
                        })
                      : t(($) => $.desktop.ai_services.policy_external_allowed)
                    : t(($) => $.desktop.ai_services.policy_external_blocked)}
                </span>
              </div>
            </div>
          </div>
        </SettingsCard>
      )}

      <SettingsSection
        title={t(($) => $.desktop.ai_services.source_mode_heading)}
        description={t(($) => $.desktop.ai_services.source_mode_description)}
      >
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-labelledby={`${id}-mode`}>
          {SOURCE_MODES.map((mode) => {
            const active = snapshot.mode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                aria-disabled={saving}
                onClick={() => void updateMode(mode)}
                className={cn(
                  "rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-primary bg-primary/5 text-foreground"
                    : "border-border bg-card text-foreground hover:bg-muted/40",
                )}
              >
                <div className="text-body font-medium">{modeLabel(mode)}</div>
                <p className="mt-1 text-caption text-muted-foreground">{modeHint(mode)}</p>
              </button>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.desktop.ai_services.providers_heading)}
        description={t(($) => $.desktop.ai_services.providers_description)}
      >
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setForm(createEmptyForm());
                setFormTestResult(null);
                setAvailableModels([]);
              }}
            >
              <Plus className="mr-1.5 size-3.5" />
              {t(($) => $.desktop.ai_services.add_provider)}
            </Button>
          </div>

          {snapshot && snapshot.providers.length === 0 ? (
            <SettingsCard className="p-4 text-caption text-muted-foreground">
              {t(($) => $.desktop.ai_services.empty_providers)}
            </SettingsCard>
          ) : (
            <div className="space-y-2">
              {(snapshot?.providers ?? []).map((provider, idx) => {
                const check = evaluateProviderPolicy(provider.baseUrl, policy);
                const testResult = testResults[provider.id];
                return (
                  <SettingsCard key={provider.id} className="p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex size-5 items-center justify-center rounded bg-muted text-caption font-medium tabular-nums">
                            {idx + 1}
                          </span>
                          <span className="text-body font-medium text-foreground">{provider.name}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-micro text-muted-foreground">
                            {provider.model}
                          </span>
                          {!check.allowed ? (
                            <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-micro text-destructive">
                              {t(($) => $.desktop.ai_services.status_blocked)}
                            </span>
                          ) : provider.enabled ? (
                            <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-micro text-emerald-700 dark:text-emerald-400">
                              {t(($) => $.desktop.ai_services.status_authorized)}
                            </span>
                          ) : (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-micro text-muted-foreground">
                              {t(($) => $.desktop.ai_services.status_disabled)}
                            </span>
                          )}
                          {provider.supportsStreaming && (
                            <span className="rounded border border-border px-1.5 py-0.5 text-micro text-muted-foreground">
                              {t(($) => $.desktop.ai_services.streaming_badge)}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                          <span className="truncate font-mono text-micro">{provider.baseUrl}</span>
                          <span>·</span>
                          <span>
                            {provider.hasApiKey
                              ? `${t(($) => $.desktop.ai_services.key_saved)} (${provider.apiKeyMask ?? "••••"})`
                              : t(($) => $.desktop.ai_services.key_none)}
                          </span>
                        </div>
                        {testResult && (
                          <p
                            className={cn(
                              "flex items-center gap-1.5 text-caption tabular-nums",
                              testResult.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive",
                            )}
                          >
                            {testResult.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
                            {testResult.ok
                              ? t(($) => $.desktop.ai_services.test_ok, {
                                  latency: testResult.totalMs,
                                  ttft: testResult.ttftMs ?? testResult.totalMs,
                                })
                              : t(($) => $.desktop.ai_services.test_failed, {
                                  reason: testResult.errorMessage ?? testResult.errorCode ?? "error",
                                })}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={t(($) => $.desktop.ai_services.move_up)}
                          disabled={idx === 0}
                          onClick={() => void moveProvider(idx, -1)}
                        >
                          <ArrowUp className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={t(($) => $.desktop.ai_services.move_down)}
                          disabled={idx === (snapshot?.providers.length ?? 0) - 1}
                          onClick={() => void moveProvider(idx, 1)}
                        >
                          <ArrowDown className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={testingId === provider.id || !check.allowed}
                          onClick={() => void testSavedProvider(provider)}
                        >
                          {testingId === provider.id
                            ? t(($) => $.desktop.ai_services.testing)
                            : t(($) => $.desktop.ai_services.test)}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void toggleProviderEnabled(provider)}
                        >
                          {provider.enabled
                            ? t(($) => $.desktop.ai_services.disable)
                            : t(($) => $.desktop.ai_services.enable)}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setForm(providerToForm(provider));
                            setFormTestResult(null);
                            setAvailableModels([]);
                          }}
                        >
                          {t(($) => $.desktop.ai_services.edit)}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={t(($) => $.desktop.ai_services.delete)}
                          onClick={() => void removeProvider(provider.id)}
                        >
                          <Trash2 className="size-3.5 text-muted-foreground" />
                        </Button>
                      </div>
                    </div>
                  </SettingsCard>
                );
              })}
            </div>
          )}

          {form && (
            <SettingsCard className="space-y-3 border-primary/40 p-4">
              <h4 className="text-body font-medium text-foreground">
                {form.id
                  ? t(($) => $.desktop.ai_services.form_edit_title)
                  : t(($) => $.desktop.ai_services.form_add_title)}
              </h4>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1 text-caption">
                  <Label htmlFor={`${id}-provider-name`} required className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_name)}
                  </Label>
                  <Input
                    id={`${id}-provider-name`}
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Internal Gateway"
                  />
                </div>
                <div className="space-y-1 text-caption">
                  <Label htmlFor={`${id}-provider-kind`} className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_kind)}
                  </Label>
                  <select
                    id={`${id}-provider-kind`}
                    value={form.kind}
                    onChange={(e) => setForm({ ...form, kind: e.target.value as AIAssistProviderKind })}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-body text-foreground"
                  >
                    <option value="openai_compatible">{t(($) => $.desktop.ai_services.kind_openai)}</option>
                    <option value="ollama">{t(($) => $.desktop.ai_services.kind_ollama)}</option>
                    <option value="lm_studio">{t(($) => $.desktop.ai_services.kind_lmstudio)}</option>
                  </select>
                </div>
                <div className="space-y-1 text-caption sm:col-span-2">
                  <Label htmlFor={`${id}-provider-base-url`} required className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_base_url)}
                  </Label>
                  <Input
                    id={`${id}-provider-base-url`}
                    required
                    value={form.baseUrl}
                    onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                    placeholder="http://127.0.0.1:11434/v1"
                  />
                </div>
                <div className="space-y-1 text-caption sm:col-span-2">
                  <Label htmlFor={`${id}-provider-api-key`} className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_api_key)}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id={`${id}-provider-api-key`}
                      type="password"
                      autoComplete="off"
                      value={form.apiKey}
                      onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearApiKey: false })}
                      placeholder={
                        form.hasExistingKey && !form.clearApiKey
                          ? `${form.apiKeyMask ?? "••••"} · ${t(($) => $.desktop.ai_services.field_api_key_placeholder)}`
                          : t(($) => $.desktop.ai_services.field_api_key_placeholder)
                      }
                    />
                    {form.hasExistingKey && !form.clearApiKey && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setForm({ ...form, apiKey: "", clearApiKey: true })}
                      >
                        {t(($) => $.desktop.ai_services.clear_key)}
                      </Button>
                    )}
                  </div>
                </div>
                <div className="space-y-1 text-caption sm:col-span-2">
                  <Label htmlFor={`${id}-provider-model`} required className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_model)}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id={`${id}-provider-model`}
                      required
                      value={form.model}
                      onChange={(e) => setForm({ ...form, model: e.target.value })}
                      placeholder="qwen2.5:14b"
                      list={`${id}-models`}
                    />
                    <datalist id={`${id}-models`}>
                      {availableModels.map((modelName) => (
                        <option key={modelName} value={modelName} />
                      ))}
                    </datalist>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={fetchingModels || !form.baseUrl.trim()}
                      onClick={() => void fetchModelsForForm()}
                    >
                      <RefreshCw className={cn("mr-1.5 size-3.5", fetchingModels && "animate-spin")} />
                      {fetchingModels
                        ? t(($) => $.desktop.ai_services.fetching_models)
                        : t(($) => $.desktop.ai_services.fetch_models)}
                    </Button>
                  </div>
                </div>
                <div className="space-y-1 text-caption">
                  <Label htmlFor={`${id}-provider-timeout`} className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_timeout)}
                  </Label>
                  <Input
                    id={`${id}-provider-timeout`}
                    type="number"
                    min={5}
                    max={180}
                    value={form.timeoutSec}
                    onChange={(e) => setForm({ ...form, timeoutSec: Number(e.target.value) || 45 })}
                  />
                </div>
                <div className="space-y-1 text-caption">
                  <Label htmlFor={`${id}-provider-retries`} className="text-caption text-muted-foreground">
                    {t(($) => $.desktop.ai_services.field_retries)}
                  </Label>
                  <Input
                    id={`${id}-provider-retries`}
                    type="number"
                    min={0}
                    max={3}
                    value={form.maxRetries}
                    onChange={(e) => setForm({ ...form, maxRetries: Number(e.target.value) || 0 })}
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-caption text-foreground">
                <input
                  type="checkbox"
                  checked={form.supportsStreaming}
                  onChange={(e) => setForm({ ...form, supportsStreaming: e.target.checked })}
                />
                {t(($) => $.desktop.ai_services.field_streaming)}
              </label>
              {formTestResult && (
                <p
                  className={cn(
                    "flex items-center gap-1.5 text-caption tabular-nums",
                    formTestResult.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive",
                  )}
                >
                  {formTestResult.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
                  {formTestResult.ok
                    ? t(($) => $.desktop.ai_services.test_ok, {
                        latency: formTestResult.totalMs,
                        ttft: formTestResult.ttftMs ?? formTestResult.totalMs,
                      })
                    : t(($) => $.desktop.ai_services.test_failed, {
                        reason: formTestResult.errorMessage ?? formTestResult.errorCode ?? "error",
                      })}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={testingId === "form" || !form.baseUrl.trim() || !form.model.trim()}
                  onClick={() => void testFormConnection()}
                >
                  {testingId === "form"
                    ? t(($) => $.desktop.ai_services.testing)
                    : t(($) => $.desktop.ai_services.test)}
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setForm(null);
                      setFormTestResult(null);
                    }}
                  >
                    {t(($) => $.desktop.ai_services.cancel)}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving || !form.name.trim() || !form.baseUrl.trim() || !form.model.trim()}
                    onClick={() => void saveForm()}
                  >
                    {t(($) => $.desktop.ai_services.save)}
                  </Button>
                </div>
              </div>
            </SettingsCard>
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title={t(($) => $.desktop.ai_services.feature_heading)}
        description={t(($) => $.desktop.ai_services.feature_description)}
      >
        <SettingsCard className="divide-y divide-border">
          {FEATURES.map((feature) => (
            <div key={feature} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <span className="text-body text-foreground">{featureLabel(feature)}</span>
              <select
                aria-label={featureLabel(feature)}
                value={snapshot?.featureAssignments[feature] ?? ""}
                disabled={saving}
                onChange={(e) => void updateFeatureAssignment(feature, e.target.value)}
                className="h-9 min-w-52 rounded-md border border-input bg-background px-3 text-body text-foreground"
              >
                <option value="">{t(($) => $.desktop.ai_services.feature_default)}</option>
                {(snapshot?.providers ?? []).filter((item) => item.enabled).map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name} · {provider.model}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>

      {!health ? <DesktopSettingsReadFeedback
        label={t(($) => $.desktop.ai_services.health_heading)}
        failed={healthFailed}
        retry={retryRead}
      /> : (() => {
        const mode = snapshot.mode;
        const enabledAuthorized = (snapshot?.providers ?? []).filter(
          (item) => item.enabled && evaluateProviderPolicy(item.baseUrl, policy).allowed,
        );
        const chainNodes: Array<{ id: string; title: string; subtitle: string; health?: AIAssistProviderHealth }> = [];
        if (mode === "server" || mode === "auto") {
          chainNodes.push({
            id: AI_ASSIST_SERVER_PROVIDER_ID,
            title: t(($) => $.desktop.ai_services.failover_server_label),
            subtitle: serverPolicy?.server_enabled === false
              ? t(($) => $.desktop.ai_services.policy_server_disabled)
              : (health?.providers[AI_ASSIST_SERVER_PROVIDER_ID]?.model || "server"),
            health: health?.providers[AI_ASSIST_SERVER_PROVIDER_ID],
          });
        }
        if (mode === "local" || mode === "auto") {
          for (const provider of enabledAuthorized) {
            chainNodes.push({
              id: provider.id,
              title: provider.name,
              subtitle: provider.model,
              health: health?.providers[provider.id],
            });
          }
        }

        const healthRows: Array<{
          id: string;
          name: string;
          model: string;
          canRetest: boolean;
          entry?: AIAssistProviderHealth;
        }> = [
          {
            id: AI_ASSIST_SERVER_PROVIDER_ID,
            name: t(($) => $.desktop.ai_services.failover_server_label),
            model: health?.providers[AI_ASSIST_SERVER_PROVIDER_ID]?.model || "server",
            canRetest: false,
            entry: health?.providers[AI_ASSIST_SERVER_PROVIDER_ID],
          },
          ...(snapshot?.providers ?? []).map((provider) => ({
            id: provider.id,
            name: provider.name,
            model: provider.model,
            canRetest: true,
            entry: health?.providers[provider.id],
          })),
        ];

        const activeEntry = health?.activeProviderId ? health.providers[health.activeProviderId] : undefined;
        const openCount = healthRows.filter(
          (row) => row.entry?.state === "open" && (row.entry.openUntil ?? 0) > nowMs,
        ).length;

        const formatMs = (value: number | null | undefined) => (value == null ? "—" : `${value}ms`);
        const formatTime = (iso: string | null | undefined) => {
          if (!iso) return null;
          const date = new Date(iso);
          return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString();
        };

        const renderCircuitBadge = (entry?: AIAssistProviderHealth) => {
          if (!entry || entry.state === "closed") {
            return (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-micro font-medium text-emerald-700 dark:text-emerald-400">
                {t(($) => $.desktop.ai_services.health_state_closed)}
              </span>
            );
          }
          if (entry.state === "open") {
            const remaining = Math.max(0, Math.ceil(((entry.openUntil ?? nowMs) - nowMs) / 1000));
            return (
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-micro font-medium tabular-nums text-destructive">
                {t(($) => $.desktop.ai_services.health_state_open, { seconds: remaining })}
              </span>
            );
          }
          return (
            <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-micro font-medium text-amber-700 dark:text-amber-400">
              {t(($) => $.desktop.ai_services.health_state_half_open)}
            </span>
          );
        };

        return (
          <>
            <SettingsSection
              title={t(($) => $.desktop.ai_services.failover_heading)}
              description={t(($) => $.desktop.ai_services.failover_description)}
            >
              <SettingsCard className="p-3">
                <div className="flex flex-wrap items-center gap-2">
                  {chainNodes.map((node, index) => (
                    <div key={node.id} className="flex items-center gap-2">
                      <div className="rounded-md border border-border bg-background px-3 py-2">
                        <div className="flex items-center gap-2">
                          <span className="text-caption font-medium text-foreground">
                            {index + 1}. {node.title}
                          </span>
                          {renderCircuitBadge(node.health)}
                        </div>
                        <p className="mt-0.5 text-micro text-muted-foreground">{node.subtitle}</p>
                      </div>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    </div>
                  ))}
                  <div className="rounded-md border border-dashed border-border bg-muted/30 px-3 py-2">
                    <p className="text-caption font-medium text-foreground">
                      {t(($) => $.desktop.ai_services.failover_manual_fallback)}
                    </p>
                    <p className="mt-0.5 text-micro text-muted-foreground">
                      {t(($) => $.desktop.ai_services.failover_manual_hint)}
                    </p>
                  </div>
                </div>
              </SettingsCard>
            </SettingsSection>

            <SettingsSection
              title={t(($) => $.desktop.ai_services.health_heading)}
              description={t(($) => $.desktop.ai_services.health_description)}
            >
              <div className="grid gap-2 sm:grid-cols-3">
                <SettingsCard className="p-3">
                  <p className="text-micro text-muted-foreground">
                    {t(($) => $.desktop.ai_services.health_active_service)}
                  </p>
                  <p className="mt-1 truncate text-body font-medium text-foreground">
                    {health?.activeProviderName ?? t(($) => $.desktop.ai_services.health_active_none)}
                  </p>
                  <p className="truncate text-caption text-muted-foreground">
                    {health?.activeModel ?? "—"}
                  </p>
                </SettingsCard>
                <SettingsCard className="p-3">
                  <p className="text-micro text-muted-foreground">
                    {t(($) => $.desktop.ai_services.health_last_latency)}
                  </p>
                  <p className="mt-1 text-body font-medium tabular-nums text-foreground">
                    {formatMs(activeEntry?.lastTtftMs)} / {formatMs(activeEntry?.lastTotalMs)}
                  </p>
                  <p className="truncate text-caption text-muted-foreground">
                    {formatTime(activeEntry?.lastSuccessAt)
                      ? t(($) => $.desktop.ai_services.health_last_success, { time: formatTime(activeEntry?.lastSuccessAt)! })
                      : t(($) => $.desktop.ai_services.health_last_success_none)}
                  </p>
                </SettingsCard>
                <SettingsCard className="p-3">
                  <p className="text-micro text-muted-foreground">
                    {t(($) => $.desktop.ai_services.health_open_circuits)}
                  </p>
                  <p className={cn("mt-1 text-body font-medium tabular-nums", openCount > 0 ? "text-destructive" : "text-foreground")}>
                    {openCount}
                  </p>
                  <p className="flex items-center gap-1 text-caption text-muted-foreground">
                    <Activity className="size-3" aria-hidden />
                    {healthRows.length}
                  </p>
                </SettingsCard>
              </div>

              <SettingsCard className="mt-3 divide-y divide-border">
                {healthRows.map((row) => {
                  const lastSuccess = formatTime(row.entry?.lastSuccessAt);
                  const isOpenOrHalf = row.entry && row.entry.state !== "closed";
                  return (
                    <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-body font-medium text-foreground">{row.name}</span>
                          <span className="text-caption text-muted-foreground">{row.model}</span>
                          {renderCircuitBadge(row.entry)}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption tabular-nums text-muted-foreground">
                          <span>
                            {t(($) => $.desktop.ai_services.health_metrics_line, {
                              ttft: formatMs(row.entry?.lastTtftMs),
                              total: formatMs(row.entry?.lastTotalMs),
                            })}
                          </span>
                          <span>
                            {t(($) => $.desktop.ai_services.health_failures, {
                              count: row.entry?.consecutiveFailures ?? 0,
                            })}
                          </span>
                          <span>
                            {lastSuccess
                              ? t(($) => $.desktop.ai_services.health_last_success, { time: lastSuccess })
                              : t(($) => $.desktop.ai_services.health_last_success_none)}
                          </span>
                        </div>
                        <p className={cn("text-caption", row.entry?.lastErrorCode ? "text-destructive" : "text-muted-foreground")}>
                          {row.entry?.lastErrorCode
                            ? t(($) => $.desktop.ai_services.health_last_error, { code: row.entry.lastErrorCode })
                            : t(($) => $.desktop.ai_services.health_last_error_none)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {isOpenOrHalf && (
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            disabled={resettingId === row.id}
                            onClick={() => void resetCircuit(row.id, row.name)}
                          >
                            <RotateCcw className="mr-1 size-3.5" aria-hidden />
                            {t(($) => $.desktop.ai_services.health_reset)}
                          </Button>
                        )}
                        {row.canRetest && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={testingId === row.id}
                            onClick={() => {
                              const target = snapshot?.providers.find((p) => p.id === row.id);
                              if (target) void testSavedProvider(target);
                            }}
                          >
                            {testingId === row.id
                              ? t(($) => $.desktop.ai_services.testing)
                              : t(($) => $.desktop.ai_services.health_retest)}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </SettingsCard>
            </SettingsSection>
          </>
        );
      })()}
    </SettingsTab>
  );
}
