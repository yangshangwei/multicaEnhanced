import type { SettingsIntroductionProps } from "@multica/views/settings";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowDownToLine, Check, Loader2 } from "lucide-react";
import { Button } from "@multica/ui/components/ui/button";
import { Switch } from "@multica/ui/components/ui/switch";
import { useT } from "@multica/views/i18n";
import { PageLoading } from "@multica/views/common/page-loading";
import { SettingsCard, SettingsRow, SettingsTab } from "@multica/views/settings";
import { toast } from "sonner";
import type { UpdateStatus } from "../../../shared/updater-types";

export function UpdatesSettingsTab({ introduction }: SettingsIntroductionProps = {}) {
  const { t } = useT("settings");
  const [state, setState] = useState<UpdateStatus>({ status: "idle" });
  const [automaticUpdates, setAutomaticUpdates] = useState(true);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [savingPreference, setSavingPreference] = useState(false);
  const checkingRef = useRef(false);
  const statusRevision = useRef(0);
  const currentVersion = window.desktopAPI.appInfo.version;

  useEffect(() => {
    let mounted = true;
    const revision = statusRevision.current;
    const unsubscribe = window.updater.onStatus((snapshot) => {
      statusRevision.current += 1;
      setState(snapshot);
    });
    void window.updater.getStatus().then((snapshot) => {
      if (mounted && revision === statusRevision.current) setState(snapshot);
    }).catch(() => {
      // A manual check can still recover if this initial IPC request fails.
    });
    void window.updater
      .getPreferences()
      .then((preferences) => {
        if (mounted) setAutomaticUpdates(preferences.automaticUpdates);
      })
      .catch(() => {
        // The main process falls back to enabled when preferences cannot be
        // read. Keep the same safe default if IPC itself becomes unavailable.
      })
      .finally(() => {
        if (mounted) setPreferencesReady(true);
      });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const handleAutomaticUpdatesChange = useCallback(
    async (enabled: boolean) => {
      setSavingPreference(true);
      try {
        const preferences = await window.updater.setAutomaticUpdates(enabled);
        setAutomaticUpdates(preferences.automaticUpdates);
        toast.success(t(($) => $.auto_save.toast_saved), {
          id: "settings-auto-save",
        });
      } catch {
        toast.error(t(($) => $.desktop.updates.automatic_updates_save_failed));
      } finally {
        setSavingPreference(false);
      }
    },
    [t],
  );

  const handleCheck = useCallback(async () => {
    // aria-disabled preserves native focus, so also guard synchronous activation.
    if (checkingRef.current || state.status === "checking" || state.status === "downloading") return;
    if (state.status === "ready") {
      try {
        await window.updater.installUpdate();
      } catch {
        toast.error(t(($) => $.desktop.updates.restart_failed));
      }
      return;
    }
    checkingRef.current = true;
    statusRevision.current += 1;
    setState({ status: "checking" });
    try {
      const result = await window.updater.checkForUpdates();
      if (!result.ok) {
        setState((current) => current.status === "checking" ? { status: "error", message: result.error } : current);
        return;
      }
      setState((current) => {
        if (current.status !== "checking") return current;
        return result.available
          ? { status: "downloading", version: result.latestVersion }
          : { status: "up-to-date" };
      });
    } catch {
      setState((current) => current.status === "checking"
        ? { status: "error", message: t(($) => $.desktop.updates.check_failed) }
        : current);
    } finally {
      checkingRef.current = false;
    }
  }, [state, t]);

  return (
    <SettingsTab introduction={introduction}
      title={t(($) => $.desktop.updates.title)}
      description={t(($) => $.desktop.updates.description)}
    >
      <SettingsCard>
        <SettingsRow label={t(($) => $.desktop.updates.current_version)}>
          <span className="font-mono text-caption text-muted-foreground">
            v{currentVersion}
          </span>
        </SettingsRow>

        <SettingsRow
          label={t(($) => $.desktop.updates.automatic_updates_title)}
          description={t(($) => $.desktop.updates.automatic_updates_description)}
        >
          {preferencesReady ? (
            <Switch
              checked={automaticUpdates}
              onCheckedChange={handleAutomaticUpdatesChange}
              disabled={savingPreference}
              aria-label={t(($) => $.desktop.updates.automatic_updates_title)}
            />
          ) : <PageLoading compact desktop />}
        </SettingsRow>

        <SettingsRow
          label={t(($) => $.desktop.updates.check_section_title)}
          align="start"
          description={
            <>
              <p>{t(($) => $.desktop.updates.check_section_description)}</p>
              <div role="status" aria-live="polite" aria-atomic="true">
                {state.status === "up-to-date" && (
                  <p className="mt-2 inline-flex items-center gap-1.5">
                    <Check className="size-3.5 text-success" />
                    {t(($) => $.desktop.updates.up_to_date)}
                  </p>
                )}
                {state.status === "downloading" && (
                  <p className="mt-2 inline-flex items-center gap-1.5">
                    <ArrowDownToLine className="size-3.5 text-primary" />
                    {t(($) => $.desktop.updates.downloading, {
                      version: state.version,
                    })}
                    {state.percent !== undefined && <span className="tabular-nums">{state.percent}%</span>}
                  </p>
                )}
                {state.status === "ready" && (
                  <p className="mt-2">{t(($) => $.desktop.updates.ready, { version: state.version })}</p>
                )}
                {state.status === "error" && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-destructive">
                    <AlertCircle className="size-3.5" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{state.message}</span>
                  </p>
                )}
              </div>
            </>
          }
        >
          <Button
            variant="outline"
            size="sm"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={handleCheck}
            aria-disabled={state.status === "checking" || state.status === "downloading"}
          >
            {state.status === "checking" ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t(($) => $.desktop.updates.checking)}
              </>
            ) : (
              state.status === "ready" ? t(($) => $.desktop.updates.restart)
              : state.status === "error" ? t(($) => $.desktop.updates.retry)
              : t(($) => $.desktop.updates.check_now)
            )}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsTab>
  );
}
