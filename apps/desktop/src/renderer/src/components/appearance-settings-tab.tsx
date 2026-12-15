import type { SettingsIntroductionProps } from "@multica/views/settings";
import { useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsTab,
} from "@multica/views/settings";
import { useT } from "@multica/views/i18n";
import { useDesktopAppearance } from "../platform/desktop-appearance-provider";
import {
  CLASSIC_DESKTOP_SKINS,
  SPATIAL_DESKTOP_SKINS,
  isSpatialDesktopSkin,
  type DesktopSkin,
} from "../../../shared/appearance";

function previewTopRim(skin: DesktopSkin): string | undefined {
  switch (skin) {
    case "prism":
      return "linear-gradient(90deg, transparent 5%, #38bdf8 32%, #2563eb 60%, #8b5cf6 88%, transparent)";
    case "nebula":
      return "linear-gradient(90deg, transparent 5%, #38bdf8 26%, #a855f7 56%, #ec4899 88%, transparent)";
    case "vanguard":
      return "linear-gradient(90deg, var(--skin-energy) 0%, transparent 55%, var(--skin-energy-secondary) 100%)";
    case "obsidian":
      return "linear-gradient(90deg, transparent 10%, var(--skin-specular) 40%, var(--skin-energy) 70%, transparent 95%)";
    case "hologram":
      return "linear-gradient(90deg, transparent 8%, var(--skin-energy) 45%, var(--skin-energy-secondary) 78%, transparent 95%)";
    case "titanium":
      return "linear-gradient(90deg, transparent 6%, var(--skin-specular) 45%, var(--skin-energy) 80%, transparent 95%)";
    default:
      return undefined;
  }
}

/** Abstract previews inherit the same palette as the real desktop surfaces. */
function SkinPreview({ skin, dark }: { skin: DesktopSkin; dark: boolean }) {
  const translucent = skin === "glass" || isSpatialDesktopSkin(skin);
  const topRim = previewTopRim(skin);
  const canvasTexture =
    skin === "vanguard"
      ? {
          backgroundImage:
            "radial-gradient(color-mix(in srgb, var(--skin-muted-ink) 22%, transparent) 1px, transparent 1px)",
          backgroundSize: "8px 8px",
        }
      : skin === "hologram"
        ? {
            backgroundImage:
              "linear-gradient(color-mix(in srgb, var(--skin-energy) 10%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--skin-energy) 10%, transparent) 1px, transparent 1px)",
            backgroundSize: "10px 10px",
          }
        : undefined;

  return (
    <span
      aria-hidden="true"
      data-skin-preview={skin}
      className={`relative block aspect-[16/10] overflow-hidden rounded-[var(--radius)] border border-[var(--surface-border)] bg-[var(--page-canvas)] ${dark ? "dark" : ""}`}
      style={
        translucent
          ? {
              background:
                "radial-gradient(ellipse at 0% 35%, var(--skin-glass-blue), transparent 65%), radial-gradient(ellipse at 24% 95%, var(--skin-glass-pink), transparent 62%), var(--skin-glass-base)",
            }
          : undefined
      }
    >
      {topRim && (
        <span
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
          style={{ background: topRim }}
        />
      )}
      <span
        className="flex h-1/6 items-center gap-1 border-b border-[var(--surface-border)] bg-[var(--app-shell)] px-2"
        style={translucent ? { backgroundColor: "var(--skin-glass-shell)" } : undefined}
      >
        <span className="size-1.5 rounded-full bg-[var(--brand)]" />
        <span className="h-1 w-1/4 rounded-full bg-[var(--muted-foreground)]" />
        <span className="h-1 w-1/6 rounded-full bg-[var(--surface-selected)]" />
      </span>
      <span className="flex h-5/6">
        <span
          className="flex w-1/4 flex-col gap-2 border-r border-[var(--surface-border)] bg-[var(--sidebar)] px-2 py-2.5"
          style={translucent ? { backgroundColor: "var(--skin-glass-shell)" } : undefined}
        >
          <span className="h-1 w-full rounded-full bg-[var(--muted-foreground)]" />
          <span className="h-2 w-full rounded-[var(--radius)] bg-[var(--brand)]" />
          <span className="h-1 w-3/4 rounded-full bg-[var(--muted-foreground)]" />
        </span>
        <span
          className="flex flex-1 flex-col gap-2 bg-[var(--page-canvas)] p-2.5"
          style={canvasTexture}
        >
          <span className="mb-0.5 h-1.5 w-1/2 rounded-full bg-[var(--foreground)]" />
          <span
            className="h-3 w-full rounded-[var(--radius)] border border-[var(--surface-border)] bg-[var(--surface-selected)]"
            style={
              isSpatialDesktopSkin(skin)
                ? { borderColor: "var(--skin-selection-line)" }
                : undefined
            }
          />
          <span className="h-1 w-4/5 rounded-full bg-[var(--muted-foreground)]" />
          <span className="h-1 w-3/5 rounded-full bg-[var(--muted-foreground)]" />
        </span>
      </span>
    </span>
  );
}

export function AppearanceSettingsTab({ introduction }: SettingsIntroductionProps = {}) {
  const { t } = useT("settings");
  const { skin, setSkin } = useDesktopAppearance();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const id = useId();
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const selectSkin = async (next: DesktopSkin) => {
    if (savingRef.current || next === skin) return;
    savingRef.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      await setSkin(next);
      toast.success(t(($) => $.auto_save.toast_saved), { id: "desktop-appearance-saved" });
    } catch {
      setSaveFailed(true);
      toast.error?.(t(($) => $.desktop.appearance.save_failed), { id: "desktop-appearance-saved" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const modeOptions = [
    { value: "light", label: t(($) => $.preferences.theme.light) },
    { value: "dark", label: t(($) => $.preferences.theme.dark) },
    { value: "system", label: t(($) => $.preferences.theme.system) },
  ];

  const skinGroups = [
    {
      key: "spatial" as const,
      title: t(($) => $.desktop.appearance.groups.spatial),
      options: SPATIAL_DESKTOP_SKINS,
    },
    {
      key: "classic" as const,
      title: t(($) => $.desktop.appearance.groups.classic),
      options: CLASSIC_DESKTOP_SKINS,
    },
  ];

  return (
    <SettingsTab
      introduction={introduction}
      title={t(($) => $.desktop.tabs.appearance)}
      description={t(($) => $.desktop.appearance.description)}
    >
      <SettingsSection>
        <SettingsCard>
          <SettingsRow
            label={t(($) => $.desktop.appearance.mode)}
            description={t(($) => $.desktop.appearance.mode_hint)}
            size="select"
          >
            <Select
              items={modeOptions}
              value={theme ?? "system"}
              onValueChange={(next) => {
                if (next && next !== theme) void setTheme(next);
              }}
            >
              <SelectTrigger size="sm" className="w-full" aria-label={t(($) => $.desktop.appearance.mode)}>
                <SelectValue>{modeOptions.find((option) => option.value === (theme ?? "system"))?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                {modeOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <fieldset className="min-w-0" aria-describedby={`${id}-skin-hint`} aria-busy={saving}>
        <legend className="text-body font-semibold">{t(($) => $.desktop.appearance.skin)}</legend>
        <p id={`${id}-skin-hint`} className="mt-1 text-caption leading-5 text-muted-foreground">
          {t(($) => $.desktop.appearance.skin_hint)}
        </p>

        <div className="mt-4 space-y-5">
          {skinGroups.map((group) => (
            <div key={group.key} data-skin-group={group.key}>
              <h3 className="text-label font-medium text-muted-foreground">{group.title}</h3>
              <div className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3">
                {group.options.map((option) => (
                  <label
                    key={option}
                    data-selected={skin === option}
                    className="relative min-w-0 cursor-pointer rounded-lg border border-surface-border p-2.5 hover:bg-surface-hover has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring data-[selected=true]:border-brand data-[selected=true]:bg-surface-selected"
                  >
                    <SkinPreview skin={option} dark={resolvedTheme === "dark"} />
                    <span className="mt-2 flex items-center gap-2">
                      <input
                        type="radio"
                        name={`${id}-skin`}
                        value={option}
                        checked={skin === option}
                        aria-labelledby={`${id}-${option}-name`}
                        aria-describedby={`${id}-${option}-description`}
                        aria-disabled={saving}
                        className="size-4 shrink-0 accent-brand"
                        onClick={(event) => { if (savingRef.current) event.preventDefault(); }}
                        onChange={() => void selectSkin(option)}
                      />
                      <span id={`${id}-${option}-name`} className="min-w-0 flex-1 break-words text-body font-medium">
                        {t(($) => $.desktop.appearance.skins[option].name)}
                      </span>
                      {skin === option && <Check aria-hidden="true" className="size-4 shrink-0 text-brand" />}
                    </span>
                    <span id={`${id}-${option}-description`} className="mt-1 block text-caption leading-5 text-muted-foreground">
                      {t(($) => $.desktop.appearance.skins[option].description)}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p role="status" className="mt-3 min-h-5 text-caption text-muted-foreground">
          {saving ? t(($) => $.auto_save.saving) : saveFailed ? t(($) => $.desktop.appearance.save_failed) : ""}
        </p>
      </fieldset>

      <p className="max-w-2xl text-caption leading-5 text-muted-foreground">
        {t(($) => $.desktop.appearance.glass_hint)}
      </p>
    </SettingsTab>
  );
}
