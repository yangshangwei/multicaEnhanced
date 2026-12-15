import type { SettingsIntroductionProps } from "@multica/views/settings";
import { useEffect, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { DesktopSettingsReadFeedback } from "./desktop-settings-read-feedback";
import { SettingsCard, SettingsRow, SettingsTab } from "@multica/views/settings";
import { useT } from "@multica/views/i18n";
import { toast } from "sonner";
import type { CloseBehavior } from "../../../shared/close-behavior";

/**
 * desktop-behavior-settings-tab.tsx
 *
 * Settings tab hosting the close-behavior preference (quit / minimize /
 * ask). Uses the same SettingsTab wrapper as runtime-config-settings-tab
 * and other desktop settings to keep visual rhythm.
 *
 * Lives in the desktop renderer, not packages/views — this is platform
 * plumbing, not business UI, so it should not be renderable from web.
 */
export function DesktopBehaviorSettingsTab({ introduction }: SettingsIntroductionProps = {}) {
  const { t } = useT("desktop");
  const [behavior, setBehavior] = useState<CloseBehavior | null>(null);
  const [traySupported, setTraySupported] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [b, s] = await Promise.all([
        window.closeBehaviorAPI.get(),
        window.closeBehaviorAPI.isTraySupported(),
      ]);
      if (cancelled) return;
      setBehavior(b);
      setTraySupported(s);
    })().catch(() => {
      if (!cancelled) setReadFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const onChange = async (next: CloseBehavior) => {
    if (next === behavior) return;
    setBehavior(next);
    setSaving(true);
    try {
      const result = await window.closeBehaviorAPI.set(next);
      if (!result.ok) {
        toast.error(result.reason ?? "persist_failed");
        // Main exposes only the last successfully persisted preference.
        setBehavior(await window.closeBehaviorAPI.get());
      } else {
        toast.success(t(($) => $.close_behavior.saved), {
          id: "desktop-close-behavior-saved",
        });
      }
    } finally {
      setSaving(false);
    }
  };

  if (behavior === null || traySupported === null) {
    return (
      <SettingsTab introduction={introduction}
        title={t(($) => $.close_behavior.title)}
        description={t(($) => $.close_behavior.description)}
      >
        <DesktopSettingsReadFeedback
          label={t(($) => $.close_behavior.title)}
          failed={readFailed}
          retry={() => { setReadFailed(false); setAttempt((n) => n + 1); }}
        />
      </SettingsTab>
    );
  }

  const items = [
    { value: "quit" as const, label: t(($) => $.close_behavior.quit) },
    { value: "minimize" as const, label: t(($) => $.close_behavior.minimize) },
    { value: "ask" as const, label: t(($) => $.close_behavior.ask) },
  ];
  const availableItems = items.filter((item) => traySupported || item.value !== "minimize");

  return (
    <SettingsTab introduction={introduction}
      title={t(($) => $.close_behavior.title)}
      description={t(($) => $.close_behavior.description)}
    >
      <SettingsCard>
        <SettingsRow
          label={t(($) => $.close_behavior.title)}
          description={
            <>
              <p>{t(($) => $.close_behavior.description)}</p>
              {!traySupported && (
                <p className="mt-1 text-caption text-muted-foreground">
                  {t(($) => $.close_behavior.unsupported)}
                </p>
              )}
            </>
          }
          size="select-wide"
        >
          <Select
            value={behavior}
            onValueChange={(v) => void onChange(v as CloseBehavior)}
            disabled={saving}
            items={items}
          >
            <SelectTrigger size="sm" className="w-full" aria-label={t(($) => $.close_behavior.title)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {availableItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsCard>
    </SettingsTab>
  );
}
