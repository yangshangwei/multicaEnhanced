"use client";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useAuthStore } from "@multica/core/auth";
import { Button } from "@multica/ui/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { PageLoading } from "../common/page-loading";
import { useT } from "../i18n";
import { currentPath, useNavigation } from "../navigation";
import { AccountTab, type ProfileLeaveGuard } from "../settings/components/account-tab";
import { KeyboardShortcutsTab } from "../settings/components/keyboard-shortcuts-tab";
import { PersonalPreferences } from "../settings/components/personal-preferences";
import { SettingsTab } from "../settings/components/settings-layout";
import { isPersonalSettingsOwnerCurrent, usePersonalSettingsOwner, type PersonalSettingsOwner } from "../settings/components/personal-settings-owner";

import type { PersonalSettingsSection } from "@multica/core/modals";
export type { PersonalSettingsSection };

const NotificationsTab = lazy(() =>
  import("../settings/components/notifications-tab").then((m) => ({ default: m.NotificationsTab })),
);
const TokensTab = lazy(() =>
  import("../settings/components/tokens-tab").then((m) => ({ default: m.TokensTab })),
);

export interface PersonalSettingsExtraTab {
  value: string;
  label: string;
  content: (introduction: ReactNode) => ReactNode;
}

type PanelSection = PersonalSettingsSection | (string & {});

interface PersonalSettingsPanelProps {
  section: PersonalSettingsSection | null;
  onClose: () => void;
  appearanceSlot?: ReactNode;
  extraTabs?: readonly PersonalSettingsExtraTab[];
  finalFocus?: ComponentProps<typeof SheetContent>["finalFocus"];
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

function OwnedPersonalSettingsPanel({ section, onClose, appearanceSlot, extraTabs, finalFocus, owner }: PersonalSettingsPanelProps & { owner: PersonalSettingsOwner }) {
  const { t } = useT("settings");
  const [active, setActive] = useState<PanelSection>(section ?? "profile");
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
        content: () => appearanceSlot,
      });
    }
    return base;
  }, [extraTabs, appearanceSlot, t]);

  const sections: { value: PanelSection; label: string }[] = [
    { value: "profile", label: t(($) => $.page.tabs.profile) },
    { value: "preferences", label: t(($) => $.page.tabs.preferences) },
    { value: "notifications", label: t(($) => $.page.tabs.notifications) },
    { value: "shortcuts", label: t(($) => $.page.tabs.shortcuts) },
    { value: "tokens", label: t(($) => $.page.tabs.tokens) },
    ...resolvedExtraTabs.map((tab) => ({ value: tab.value, label: tab.label })),
  ];
  const resolvedActive = sections.some((item) => item.value === active) ? active : "profile";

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

  return <Sheet open={open} onOpenChange={(next) => { if (!next) void requestLeave(null); }}>
    <SheetContent className="w-full! max-w-2xl! gap-0 overflow-hidden" finalFocus={finalFocus} showCloseButton={false} showMaximizeButton={false}>
      <SheetHeader>
        <div className="flex items-center justify-between gap-3">
          <SheetTitle>{t(($) => $.personal_panel.title)}</SheetTitle>
          <Button ref={closeTrigger} variant="ghost" size="sm" className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" aria-disabled={saving} onClick={() => void requestLeave(null)}>{t(($) => $.personal_panel.close)}</Button>
        </div>
      </SheetHeader>
      <Tabs className="min-h-0 flex-1 gap-0" value={resolvedActive} onValueChange={(value) => { if (sections.some((item) => item.value === value)) void requestLeave(value as PanelSection); }}>
        <div className="shrink-0 overflow-x-auto px-4 pb-3">
          <TabsList aria-label={t(($) => $.personal_panel.sections)} className="h-auto min-h-9 w-max min-w-full justify-start max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">
            {sections.map((item) => <TabsTrigger key={item.value} value={item.value} ref={(element) => {
              if (element) sectionTriggers.current.set(item.value, element);
              else sectionTriggers.current.delete(item.value);
            }} disabled={saving} className="min-h-9 shrink-0 whitespace-nowrap px-2 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">{item.label}</TabsTrigger>)}
          </TabsList>
        </div>
        {(saving || failed) && <div role="status" className="mx-4 mb-3 space-y-2 rounded-md border border-surface-border p-3 text-body">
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
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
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
            <TabsContent value="preferences" aria-label={t(($) => $.page.tabs.preferences)}><SettingsTab title={t(($) => $.page.tabs.preferences)}><PersonalPreferences /></SettingsTab></TabsContent>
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
      </Tabs>
    </SheetContent>
  </Sheet>;
}
