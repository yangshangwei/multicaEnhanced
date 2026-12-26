"use client";

import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { Palette, X } from "lucide-react";
import { useAuthStore } from "@multica/core/auth";
import { useFeatureEnabled } from "@multica/core/config";
import {
  BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG,
  PLUGINS_V1_FLAG,
} from "@multica/core/feature-flags";
import { useWorkspaceScope, WorkspaceScopeProvider } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { PageLoading } from "../common/page-loading";
import { useT } from "../i18n";
import { currentPath, useNavigation } from "../navigation";
import { AccountTab, type ProfileLeaveGuard } from "../settings/components/account-tab";
import { KeyboardShortcutsTab } from "../settings/components/keyboard-shortcuts-tab";
import { NavigationPreferencesSection } from "../settings/components/navigation-preferences-section";
import { PersonalPreferences } from "../settings/components/personal-preferences";
import { SettingsTab } from "../settings/components/settings-layout";
import {
  SETTINGS_NAV_GROUPS,
  visibleSettingsNavGroups,
  type SettingsNavGroupId,
} from "../settings/components/settings-nav";
import { isPersonalSettingsOwnerCurrent, usePersonalSettingsOwner, type PersonalSettingsOwner } from "../settings/components/personal-settings-owner";

import type { PersonalSettingsSection } from "@multica/core/modals";
export type { PersonalSettingsSection };

const NotificationsTab = lazy(() =>
  import("../settings/components/notifications-tab").then((m) => ({ default: m.NotificationsTab })),
);
const TokensTab = lazy(() =>
  import("../settings/components/tokens-tab").then((m) => ({ default: m.TokensTab })),
);
const WorkspaceTab = lazy(() =>
  import("../settings/components/workspace-tab").then((m) => ({ default: m.WorkspaceTab })),
);
const MembersTab = lazy(() =>
  import("../settings/components/members-tab").then((m) => ({ default: m.MembersTab })),
);
const LabelsTab = lazy(() =>
  import("../settings/components/labels-tab").then((m) => ({ default: m.LabelsTab })),
);
const TriageSettingsTab = lazy(() =>
  import("../triage/triage-settings-tab").then((m) => ({ default: m.TriageSettingsTab })),
);
const IterationSettingsTab = lazy(() =>
  import("../iterations/iteration-settings-tab").then((m) => ({ default: m.IterationSettingsTab })),
);
const BillingTab = lazy(() =>
  import("../settings/components/billing-tab").then((m) => ({ default: m.BillingTab })),
);
const IssueStatusesTab = lazy(() =>
  import("../settings/components/issue-statuses-tab").then((m) => ({ default: m.IssueStatusesTab })),
);
const PropertiesTab = lazy(() =>
  import("../settings/components/properties-tab").then((m) => ({ default: m.PropertiesTab })),
);
const QuickActionsTab = lazy(() =>
  import("../settings/components/quick-actions-tab").then((m) => ({ default: m.QuickActionsTab })),
);
const RepositoriesTab = lazy(() =>
  import("../settings/components/repositories-tab").then((m) => ({ default: m.RepositoriesTab })),
);
const IntegrationsTab = lazy(() =>
  import("../settings/components/integrations-tab").then((m) => ({ default: m.IntegrationsTab })),
);
const PluginsTab = lazy(() =>
  import("../settings/components/plugins-tab").then((m) => ({ default: m.PluginsTab })),
);

export interface PersonalSettingsExtraTab {
  value: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  content: (introduction: ReactNode) => ReactNode;
}

type PanelSection = PersonalSettingsSection | (string & {});

interface PanelNavItem {
  value: PanelSection;
  label: string;
  icon?: ComponentType<{ className?: string }>;
}

interface PanelNavGroup {
  id: SettingsNavGroupId;
  label: string;
  items: readonly PanelNavItem[];
}

const VERTICAL_TAB_TRIGGER_CLASS =
  "h-auto min-h-8 w-full flex-none justify-start gap-2 rounded-md px-2.5 py-1.5 text-left text-label font-normal text-muted-foreground whitespace-normal [overflow-wrap:anywhere] hover:bg-surface-hover hover:text-foreground data-active:!bg-surface-selected data-active:!font-medium data-active:!text-surface-selected-foreground data-active:hover:!bg-surface-selected focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2 focus-visible:ring-0 after:hidden pointer-coarse:min-h-11";

interface PersonalSettingsPanelProps {
  section: PersonalSettingsSection | null;
  onClose: () => void;
  appearanceSlot?: ReactNode;
  extraTabs?: readonly PersonalSettingsExtraTab[];
  /** Active workspace identity when available; enables all workspace settings groups in this unified modal. */
  workspaceScope?: { id: string; slug: string; name?: string } | null;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
}

/** Keep this host mounted outside responsive Sidebar replacement, including while closed. */
export function PersonalSettingsPanel(props: PersonalSettingsPanelProps) {
  const { section, onClose } = props;
  const owner = usePersonalSettingsOwner();
  const path = currentPath(useNavigation());
  const [request, setRequest] = useState({ section: props.section, owner, path });
  if (request.section !== props.section) setRequest({ section: props.section, owner, path });
  const current = request.owner === owner && request.path === path && owner.status === "authenticated";

  useEffect(() => {
    if (section !== null && !current) onClose();
  }, [current, section, onClose]);

  return <OwnedPersonalSettingsPanel
    key={owner.generation}
    {...props}
    owner={owner}
    section={current ? props.section : null}
    finalFocus={current ? props.finalFocus : false}
  />;
}

function OwnedPersonalSettingsPanel({ section, onClose, appearanceSlot, extraTabs, workspaceScope, finalFocus, owner }: PersonalSettingsPanelProps & { owner: PersonalSettingsOwner }) {
  const { t } = useT("settings");
  const isMobile = useIsMobile();
  const navId = useId();
  const contextScope = useWorkspaceScope();
  const resolvedWorkspaceScope = workspaceScope ?? contextScope ?? null;
  const hasWorkspace = resolvedWorkspaceScope !== null;
  const pluginsEnabled = useFeatureEnabled(PLUGINS_V1_FLAG, false);
  const billingEnabled = useFeatureEnabled(BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG, false);
  const [active, setActive] = useState<PanelSection>(section ?? "profile");
  const [selectedIntegration, setSelectedIntegration] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [readState, setReadState] = useState<"idle" | "reading" | "error">("idle");
  const guard = useRef<ProfileLeaveGuard | null>(null);
  const pending = useRef(new Set<Promise<void>>());
  const mounted = useRef(true);
  const transaction = useRef(0);
  const savingRef = useRef(false);
  const readingRef = useRef(false);
  const targetRef = useRef<PanelSection | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousSection = useRef(section);
  const sectionTriggers = useRef(new Map<PanelSection, HTMLButtonElement>());
  const closeTrigger = useRef<HTMLButtonElement>(null);
  const open = section !== null;

  const stopTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; transaction.current += 1; stopTimer(); };
  }, [stopTimer]);

  useEffect(() => {
    if (section === previousSection.current) return;
    previousSection.current = section;
    transaction.current += 1;
    stopTimer();
    savingRef.current = false;
    setSaving(false);
    setSlow(false);
    setFailed(false);
    setSelectedIntegration(null);
    if (section) setActive(section);
    else if (pending.current.size > 0) setUnconfirmed(true);
  }, [section, stopTimer]);

  const registerGuard = useCallback((next: ProfileLeaveGuard | null) => { guard.current = next; }, []);
  const trackPending = useCallback((operation: Promise<void>) => {
    pending.current.add(operation);
    setPendingCount(pending.current.size);
    const settled = () => {
      pending.current.delete(operation);
      if (mounted.current && isPersonalSettingsOwnerCurrent(owner)) setPendingCount(pending.current.size);
    };
    void operation.then(settled, settled);
  }, [owner]);

  const reconcile = useCallback(async () => {
    if (readingRef.current || !isPersonalSettingsOwnerCurrent(owner) || pending.current.size > 0) return;
    readingRef.current = true;
    const observedUser = useAuthStore.getState().user;
    setReadState("reading");
    try {
      const user = await owner.api.getMe();
      if (!mounted.current || !isPersonalSettingsOwnerCurrent(owner)) return;
      // Another personal section can save while this read is pending. Its
      // newer account snapshot must survive; read again before releasing the
      // profile editor instead of publishing an older full User response.
      if (useAuthStore.getState().user !== observedUser) {
        setReadState("idle");
        return;
      }
      useAuthStore.getState().setUser(user);
      setUnconfirmed(false);
      setReadState("idle");
    } catch {
      if (mounted.current && isPersonalSettingsOwnerCurrent(owner)) setReadState("error");
    } finally {
      readingRef.current = false;
    }
  }, [owner]);
  useEffect(() => {
    if (open && unconfirmed && pendingCount === 0 && readState === "idle") void reconcile();
  }, [open, pendingCount, readState, reconcile, unconfirmed]);

  const finish = useCallback((target: PanelSection | null) => {
    setFailed(false);
    setSelectedIntegration(null);
    if (target === null) onClose();
    else setActive(target);
  }, [onClose]);

  const focusLeaveTarget = (target: PanelSection | null) => {
    // Recovery controls disappear as soon as retry starts or discard finishes.
    // Hand focus to a stable control before removing the activating button.
    const control = target === null ? closeTrigger.current : sectionTriggers.current.get(target);
    control?.focus({ preventScroll: true });
  };

  const resolvedExtraTabs = useMemo<readonly PersonalSettingsExtraTab[]>(() => {
    const base = extraTabs ? [...extraTabs] : [];
    if (appearanceSlot && !base.some((tab) => tab.value === "appearance")) {
      base.unshift({
        value: "appearance",
        label: t(($) => $.desktop.tabs.appearance),
        icon: Palette,
        content: () => appearanceSlot,
      });
    }
    return base;
  }, [extraTabs, appearanceSlot, t]);

  const flagState = useMemo(
    () => ({
      [PLUGINS_V1_FLAG]: pluginsEnabled,
      [BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG]: billingEnabled,
    }),
    [pluginsEnabled, billingEnabled],
  );

  const staticNavGroups = useMemo(
    () => visibleSettingsNavGroups(SETTINGS_NAV_GROUPS, flagState),
    [flagState],
  );

  const workspaceDisplayName =
    workspaceScope?.name?.trim() || undefined;

  const navGroups: PanelNavGroup[] = [
    ...staticNavGroups
      .filter((group) => hasWorkspace || group.id === "account")
      .map((group) => ({
        id: group.id,
        label: group.id === "account"
          ? t(($) => $.personal_panel.groups.account)
          : group.id === "workspace" && workspaceDisplayName
            ? `${t(($) => $.page.groups.workspace)} · ${workspaceDisplayName}`
            : t(($) => $.page.groups[group.id]),
        items: group.items.map((item) => ({
          value: item.value,
          label: item.kind === "static" ? t(($) => $.page.tabs[item.tabKey]) : item.label,
          icon: item.icon,
        })),
      })),
    ...(resolvedExtraTabs.length > 0
      ? [{
          id: "desktop" as const,
          label: t(($) => $.page.groups.desktop),
          items: resolvedExtraTabs.map((tab) => ({ value: tab.value, label: tab.label, icon: tab.icon })),
        }]
      : []),
  ];
  const sections = navGroups.flatMap((group) => group.items);
  const resolvedActive = sections.some((item) => item.value === active) ? active : "profile";
  const activeGroup = navGroups.find((group) => group.items.some((item) => item.value === resolvedActive)) ?? navGroups[0];
  const activeItem = sections.find((item) => item.value === resolvedActive) ?? sections[0];
  const dialogTitle = hasWorkspace ? t(($) => $.page.title) : t(($) => $.personal_panel.title);

  const requestLeave = useCallback(async (target: PanelSection | null) => {
    if (savingRef.current || !isPersonalSettingsOwnerCurrent(owner)) return;
    if (resolvedActive !== "profile" || !guard.current) { finish(target); return; }
    savingRef.current = true;
    targetRef.current = target;
    const attempt = ++transaction.current;
    setSaving(true);
    setFailed(false);
    setSlow(false);
    timer.current = setTimeout(() => {
      if (transaction.current === attempt && mounted.current) setSlow(true);
    }, 10_000);
    const saved = await guard.current.save();
    if (!mounted.current || transaction.current !== attempt || !isPersonalSettingsOwnerCurrent(owner)) return;
    stopTimer();
    savingRef.current = false;
    setSaving(false);
    setSlow(false);
    if (saved) finish(target);
    else setFailed(true);
  }, [finish, owner, resolvedActive, stopTimer]);

  const closeUnconfirmed = () => {
    guard.current?.cancelUnissued();
    transaction.current += 1;
    stopTimer();
    savingRef.current = false;
    setSaving(false);
    setUnconfirmed(true);
    setReadState("idle");
    setSlow(false);
    onClose();
  };

  return <Dialog open={open} onOpenChange={(next) => { if (!next) void requestLeave(null); }}>
    <DialogContent
      aria-describedby={undefined}
      className="h-[min(44rem,calc(100dvh-1.5rem))] w-full! max-w-[calc(100%-1rem)]! gap-0 overflow-hidden p-0 sm:max-w-[calc(100%-2rem)]! md:h-[min(46rem,calc(100dvh-3rem))] md:max-w-[960px]! lg:max-w-[1040px]!"
      finalFocus={finalFocus}
      showCloseButton={false}
      showMaximizeButton={false}
    >
      <Button
        ref={closeTrigger}
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-0.5 right-1 z-10 max-lg:size-11 lg:top-2.5 lg:right-3 [@media(any-pointer:coarse)]:top-0.5 [@media(any-pointer:coarse)]:right-1 [@media(any-pointer:coarse)]:size-11"
        aria-label={t(($) => $.personal_panel.close)}
        aria-disabled={saving}
        onClick={() => void requestLeave(null)}
      >
        <X className="size-4" aria-hidden="true" />
        <span className="sr-only">{t(($) => $.personal_panel.close)}</span>
      </Button>
      <Tabs
        orientation={isMobile ? "horizontal" : "vertical"}
        className="flex min-h-0 flex-1 flex-col gap-0 md:flex-row"
        value={resolvedActive}
        onValueChange={(value) => { if (sections.some((item) => item.value === value)) void requestLeave(value as PanelSection); }}
      >
        <div className="flex shrink-0 flex-col border-b border-surface-border bg-sidebar md:w-56 md:border-r md:border-b-0">
          <div className="flex h-12 shrink-0 items-center px-4 pe-14 md:h-auto md:px-4 md:pt-4 md:pb-2 md:pe-4">
            <DialogTitle className="truncate text-body font-semibold text-foreground">
              {dialogTitle}
            </DialogTitle>
          </div>
          {isMobile ? (
            <div className="shrink-0 overflow-x-auto px-3 pb-2.5">
              <TabsList
                aria-label={t(($) => $.personal_panel.sections)}
                className="h-auto min-h-11 w-max min-w-full justify-start"
              >
                {sections.map((item) => {
                  const Icon = item.icon;
                  return (
                    <TabsTrigger
                      key={item.value}
                      value={item.value}
                      ref={(element) => {
                        if (element) sectionTriggers.current.set(item.value, element);
                        else sectionTriggers.current.delete(item.value);
                      }}
                      onClick={() => {
                        if (item.value === "integrations" && resolvedActive === "integrations" && selectedIntegration !== null) {
                          setSelectedIntegration(null);
                        }
                      }}
                      disabled={saving}
                      className="min-h-11 shrink-0 whitespace-nowrap px-2.5"
                    >
                      {Icon ? <Icon className="size-4" aria-hidden="true" /> : null}
                      <span>{item.label}</span>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4">
              <TabsList
                aria-label={t(($) => $.personal_panel.sections)}
                variant="line"
                className="flex h-auto w-full flex-col items-stretch justify-start gap-4 p-0"
              >
                {navGroups.map((group) => (
                  <div
                    key={group.id}
                    role="group"
                    aria-labelledby={`${navId}-${group.id}`}
                    className="flex min-w-0 flex-col gap-0.5"
                  >
                    <div
                      id={`${navId}-${group.id}`}
                      className="px-2.5 pt-2 pb-1 text-micro font-medium text-muted-foreground"
                    >
                      {group.label}
                    </div>
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      return (
                        <TabsTrigger
                          key={item.value}
                          value={item.value}
                          ref={(element) => {
                            if (element) sectionTriggers.current.set(item.value, element);
                            else sectionTriggers.current.delete(item.value);
                          }}
                          onClick={() => {
                            if (item.value === "integrations" && resolvedActive === "integrations" && selectedIntegration !== null) {
                              setSelectedIntegration(null);
                            }
                          }}
                          disabled={saving}
                          className={VERTICAL_TAB_TRIGGER_CLASS}
                        >
                          {Icon ? <Icon className="size-4" aria-hidden="true" /> : null}
                          <span className="truncate">{item.label}</span>
                        </TabsTrigger>
                      );
                    })}
                  </div>
                ))}
              </TabsList>
            </div>
          )}
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
          <div className="hidden h-12 shrink-0 items-center gap-2 border-b border-surface-border px-6 pe-14 md:flex">
            <span className="shrink-0 text-caption text-muted-foreground">{activeGroup?.label}</span>
            <span className="shrink-0 text-caption text-faint-foreground" aria-hidden="true">/</span>
            <span className="min-w-0 truncate text-body font-semibold text-foreground">{activeItem?.label}</span>
          </div>
          {(saving || failed) && <div role="status" className="mx-4 mt-3 space-y-2 rounded-md border border-surface-border p-3 text-body md:mx-6 md:mt-4">
            <p>{saving ? slow ? t(($) => $.personal_panel.still_saving) : t(($) => $.personal_panel.saving) : t(($) => $.personal_panel.save_failed)}</p>
            {slow && <div className="flex flex-wrap gap-2">
              <Button className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" variant="outline" onClick={() => {
                focusLeaveTarget(null);
                setSlow(false);
                timer.current = setTimeout(() => { if (savingRef.current) setSlow(true); }, 10_000);
              }}>{t(($) => $.personal_panel.continue_waiting)}</Button>
              <Button className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" variant="outline" onClick={closeUnconfirmed}>{t(($) => $.personal_panel.close_unconfirmed)}</Button>
            </div>}
            {failed && <>
              <p className="text-caption text-muted-foreground">{t(($) => $.personal_panel.discard_hint)}</p>
              <div className="flex flex-wrap gap-2">
                <Button className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" variant="outline" onClick={() => {
                  focusLeaveTarget(targetRef.current);
                  void requestLeave(targetRef.current);
                }}>{t(($) => $.personal_panel.retry)}</Button>
                <Button className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" variant="outline" disabled={pendingCount > 0} onClick={() => {
                  if (guard.current?.discard()) {
                    focusLeaveTarget(targetRef.current);
                    finish(targetRef.current);
                  }
                }}>{t(($) => $.personal_panel.discard)}</Button>
              </div>
            </>}
          </div>}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 pb-6 md:px-6 md:py-5">
            {open && <>
              <TabsContent value="profile" aria-label={t(($) => $.page.tabs.profile)}>
                {unconfirmed ? <div role="status" className="space-y-3 rounded-md border border-surface-border p-4">
                  <p>{pendingCount > 0 ? t(($) => $.personal_panel.pending_previous) : readState === "error" ? t(($) => $.personal_panel.reconcile_failed) : t(($) => $.personal_panel.reconciling)}</p>
                  {readState === "error" && <Button className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" variant="outline" onClick={() => {
                    focusLeaveTarget("profile");
                    void reconcile();
                  }}>{t(($) => $.personal_panel.retry_read)}</Button>}
                </div> : <AccountTab onLeaveGuardChange={registerGuard} onPendingSave={trackPending} />}
              </TabsContent>
              <TabsContent value="preferences" aria-label={t(($) => $.page.tabs.preferences)}>
                <SettingsTab title={t(($) => $.page.tabs.preferences)}>
                  <PersonalPreferences />
                  <NavigationPreferencesSection workspaceId={resolvedWorkspaceScope?.id ?? null} />
                </SettingsTab>
              </TabsContent>
              <TabsContent value="notifications" aria-label={t(($) => $.page.tabs.notifications)}>
                {resolvedActive === "notifications" && (
                  <Suspense fallback={<PageLoading />}>
                    <NotificationsTab />
                  </Suspense>
                )}
              </TabsContent>
              <TabsContent value="shortcuts" aria-label={t(($) => $.page.tabs.shortcuts)}><KeyboardShortcutsTab /></TabsContent>
              <TabsContent value="tokens" aria-label={t(($) => $.page.tabs.tokens)}>
                {resolvedActive === "tokens" && (
                  <Suspense fallback={<PageLoading />}>
                    <TokensTab />
                  </Suspense>
                )}
              </TabsContent>
              {resolvedWorkspaceScope && (
                <WorkspaceScopeProvider scope={resolvedWorkspaceScope}>
                  <TabsContent value="workspace" aria-label={t(($) => $.page.tabs.general)}>
                    {resolvedActive === "workspace" && <Suspense fallback={<PageLoading />}><WorkspaceTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="members" aria-label={t(($) => $.page.tabs.members)}>
                    {resolvedActive === "members" && <Suspense fallback={<PageLoading />}><MembersTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="labels" aria-label={t(($) => $.page.tabs.labels)}>
                    {resolvedActive === "labels" && <Suspense fallback={<PageLoading />}><LabelsTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="triage" aria-label={t(($) => $.page.tabs.triage)}>
                    {resolvedActive === "triage" && <Suspense fallback={<PageLoading />}><TriageSettingsTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="iterations" aria-label={t(($) => $.page.tabs.iterations)}>
                    {resolvedActive === "iterations" && <Suspense fallback={<PageLoading />}><IterationSettingsTab /></Suspense>}
                  </TabsContent>
                  {billingEnabled && (
                    <TabsContent value="billing" aria-label={t(($) => $.page.tabs.billing)}>
                      {resolvedActive === "billing" && <Suspense fallback={<PageLoading />}><BillingTab /></Suspense>}
                    </TabsContent>
                  )}
                  <TabsContent value="issue-statuses" aria-label={t(($) => $.page.tabs.issue_statuses)}>
                    {resolvedActive === "issue-statuses" && <Suspense fallback={<PageLoading />}><IssueStatusesTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="properties" aria-label={t(($) => $.page.tabs.properties)}>
                    {resolvedActive === "properties" && <Suspense fallback={<PageLoading />}><PropertiesTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="quick-actions" aria-label={t(($) => $.page.tabs.quick_actions)}>
                    {resolvedActive === "quick-actions" && <Suspense fallback={<PageLoading />}><QuickActionsTab /></Suspense>}
                  </TabsContent>
                  <TabsContent value="repositories" aria-label={t(($) => $.page.tabs.repositories)}>
                    {resolvedActive === "repositories" && (
                      <Suspense fallback={<PageLoading />}>
                        <RepositoriesTab onOpenIntegrations={() => setActive("integrations")} />
                      </Suspense>
                    )}
                  </TabsContent>
                  <TabsContent value="integrations" aria-label={t(($) => $.page.tabs.integrations)}>
                    {resolvedActive === "integrations" && (
                      <Suspense fallback={<PageLoading />}>
                        <IntegrationsTab selectedProvider={selectedIntegration} onSelectProvider={setSelectedIntegration} />
                      </Suspense>
                    )}
                  </TabsContent>
                  {pluginsEnabled && (
                    <TabsContent value="plugins" aria-label={t(($) => $.page.tabs.plugins)}>
                      {resolvedActive === "plugins" && <Suspense fallback={<PageLoading />}><PluginsTab /></Suspense>}
                    </TabsContent>
                  )}
                </WorkspaceScopeProvider>
              )}
              {resolvedExtraTabs.map((tab) => (
                <TabsContent key={tab.value} value={tab.value} aria-label={tab.label}>
                  {resolvedActive === tab.value && (
                    <Suspense fallback={<PageLoading />}>
                      {tab.content(undefined)}
                    </Suspense>
                  )}
                </TabsContent>
              ))}
            </>}
          </div>
        </div>
      </Tabs>
    </DialogContent>
  </Dialog>;
}
