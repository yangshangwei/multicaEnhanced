"use client";

import { useContext, useState } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useCurrentWorkspace } from "@multica/core/paths";
import { iterationCapabilitiesOptions } from "@multica/core/iterations";
import { triageSettingsOptions } from "@multica/core/triage";
import { Button } from "@multica/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_PRESETS,
  useSidebarResizeSafe,
  useSidebarSafe,
} from "@multica/ui/components/ui/sidebar";
import { SidebarNavigationModeControl } from "../../layout/sidebar-navigation-mode-control";
import { SidebarNavigationEditor } from "../../layout/sidebar-navigation-editor";
import {
  SIDEBAR_NAVIGATION_ENTRIES,
  sidebarEntryAvailability,
} from "../../layout/sidebar-navigation-model";
import { useSidebarNavigationPreferences } from "../../layout/use-sidebar-navigation-preferences";
import { useT } from "../../i18n";
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-layout";

/**
 * Shared sidebar navigation and width preferences rendered in both the
 * standalone Settings page and the unified PersonalSettingsPanel dialog.
 */
export function NavigationPreferencesSection({
  workspaceId,
}: {
  /** Pass explicit workspace id (or null) to avoid subscribing to workspace list discovery. */
  workspaceId?: string | null;
} = {}) {
  if (workspaceId !== undefined) {
    return <NavigationPreferencesContent workspaceId={workspaceId} />;
  }
  return <WorkspaceBoundNavigationPreferences />;
}

function WorkspaceBoundNavigationPreferences() {
  const workspace = useCurrentWorkspace();
  return <NavigationPreferencesContent workspaceId={workspace?.id ?? null} />;
}

function NavigationPreferencesContent({
  workspaceId,
}: {
  workspaceId: string | null;
}) {
  const queryClient = useContext(QueryClientContext);
  if (workspaceId && queryClient) {
    return <WorkspaceCapabilitiesNavigationPreferences workspaceId={workspaceId} />;
  }
  return (
    <NavigationPreferencesCard
      capabilities={{ hasWorkspace: Boolean(workspaceId) }}
    />
  );
}

function WorkspaceCapabilitiesNavigationPreferences({
  workspaceId,
}: {
  workspaceId: string;
}) {
  // Editing the directory only observes existing capability snapshots.
  const { data: iteration } = useQuery({
    ...iterationCapabilitiesOptions(workspaceId),
    enabled: false,
  });
  const { data: triage } = useQuery({
    ...triageSettingsOptions(workspaceId),
    enabled: false,
  });
  return (
    <NavigationPreferencesCard
      capabilities={{
        hasWorkspace: true,
        iterationEnabled: iteration
          ? iteration.supported === true &&
            iteration.manual === true &&
            iteration.enabled === true
          : undefined,
        triageEnabled: triage?.enabled,
      }}
    />
  );
}

function NavigationPreferencesCard({
  capabilities,
}: {
  capabilities: {
    hasWorkspace: boolean;
    iterationEnabled?: boolean;
    triageEnabled?: boolean;
  };
}) {
  const { t } = useT("settings");
  const { t: layoutT } = useT("layout");
  const preferences = useSidebarNavigationPreferences();
  const [editorOpen, setEditorOpen] = useState(false);

  const entries = Object.values(SIDEBAR_NAVIGATION_ENTRIES).map((entry) => ({
    id: entry.id,
    label: layoutT(($) => $.nav[entry.labelKey]),
    availability: sidebarEntryAvailability(entry.id, capabilities),
  }));

  return (
    <SettingsSection
      title={t(($) => $.preferences.navigation.title)}
      description={t(($) => $.preferences.navigation.hint)}
    >
      <SettingsCard>
        <SettingsRow
          label={layoutT(($) => $.navigation.mode)}
          description={
            preferences.mode === "simple"
              ? layoutT(($) => $.navigation.simple_description)
              : layoutT(($) => $.navigation.full_description)
          }
        >
          <SidebarNavigationModeControl
            mode={preferences.mode}
            disabled={!preferences.ready}
            onModeChange={(mode) => {
              const changed = mode !== preferences.mode;
              setEditorOpen(false);
              preferences.setMode(mode);
              if (changed) {
                toast.success(t(($) => $.auto_save.toast_saved), {
                  id: "settings-auto-save",
                });
              }
            }}
          />
        </SettingsRow>
        <SettingsRow label={layoutT(($) => $.navigation.favorites)}>
          <SidebarNavigationEditor
            open={editorOpen}
            onOpenChange={setEditorOpen}
            entries={entries}
            pinnedEntryIds={preferences.pinnedEntryIds}
            onPinnedEntryIdsChange={preferences.setPinnedEntryIds}
            onReset={preferences.resetPinnedEntryIds}
            disabled={!preferences.ready}
            trigger={
              <Button
                variant="outline"
                disabled={!preferences.ready}
                className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11"
              >
                {layoutT(($) => $.navigation.edit)}
              </Button>
            }
          />
        </SettingsRow>
        <SidebarWidthRow />
      </SettingsCard>
    </SettingsSection>
  );
}

function SidebarWidthRow() {
  const { t } = useT("settings");
  const sidebar = useSidebarSafe();
  const resize = useSidebarResizeSafe();

  if (!sidebar || !resize || sidebar.isCompact) return null;

  const formatWidth = (width: number) =>
    width === SIDEBAR_WIDTH_DEFAULT
      ? t(($) => $.preferences.navigation.sidebar_width_default_value, { width })
      : t(($) => $.preferences.navigation.sidebar_width_value, { width });

  const presetValues: readonly number[] = SIDEBAR_WIDTH_PRESETS;
  const options = presetValues.map((value) => ({
    value: String(value),
    label: formatWidth(value),
  }));
  const currentValue = String(resize.width);
  const currentLabel =
    options.find((option) => option.value === currentValue)?.label ??
    formatWidth(resize.width);

  return (
    <SettingsRow
      label={t(($) => $.preferences.navigation.sidebar_width)}
      size="select"
    >
      <Select
        items={options}
        value={currentValue}
        onValueChange={(next) => {
          const parsed = Number(next);
          if (!Number.isFinite(parsed) || parsed === resize.width) return;
          resize.commitWidth(parsed);
          sidebar.setOpen(true);
          toast.success(t(($) => $.auto_save.toast_saved), {
            id: "settings-auto-save",
          });
        }}
      >
        <SelectTrigger
          size="sm"
          className="w-full"
          aria-label={t(($) => $.preferences.navigation.sidebar_width)}
        >
          <SelectValue>{currentLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}
