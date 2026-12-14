"use client";

import type { SettingsIntroductionProps } from "./settings-layout";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { toast } from "sonner";
import { useAuthStore } from "@multica/core/auth";
import { AvatarUploadControl } from "../../common/avatar-upload-control";
import { useT } from "../../i18n";
import {
  SettingsCard,
  SettingsRow,
  SettingsSaveState,
  SettingsSection,
  SettingsTab,
} from "./settings-layout";
import { useAutoSave } from "./use-auto-save";
import { isPersonalSettingsOwnerCurrent, usePersonalSettingsOwner, type PersonalSettingsOwner } from "./personal-settings-owner";

// Mirror server/internal/handler/auth.go:MaxProfileDescriptionLen. Counted in
// JS String.length (UTF-16 code units) here while the server counts runes,
// so a profile full of supplementary-plane emoji will trip the client cap
// before the server's — which is the safer direction of drift.
const MAX_PROFILE_DESCRIPTION_LEN = 2000;

interface ProfileDraft {
  name: string;
  profileDescription: string;
}

function profilesEqual(left: ProfileDraft, right: ProfileDraft) {
  return left.name === right.name && left.profileDescription === right.profileDescription;
}

export interface ProfileLeaveGuard {
  save: () => Promise<boolean>;
  discard: () => boolean;
  cancelUnissued: () => void;
}

interface AccountTabProps extends SettingsIntroductionProps {
  onLeaveGuardChange?: (guard: ProfileLeaveGuard | null) => void;
  onPendingSave?: (operation: Promise<void>) => void;
}

export function AccountTab(props: AccountTabProps) {
  const owner = usePersonalSettingsOwner();
  return <AccountTabContent key={owner.generation} owner={owner} {...props} />;
}

function AccountTabContent({ owner, onLeaveGuardChange, onPendingSave, introduction }: AccountTabProps & { owner: PersonalSettingsOwner }) {
  const { t } = useT("settings");
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);

  const [profileName, setProfileName] = useState(user?.name ?? "");
  const [profileDescription, setProfileDescription] = useState(
    user?.profile_description ?? "",
  );
  const nameInputId = useId();
  const nameErrorId = useId();
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const pendingWrites = useRef(0);
  const avatarPending = useRef(false);

  useEffect(() => {
    setProfileName(user?.name ?? "");
    setProfileDescription(user?.profile_description ?? "");
    // Preserve in-progress edits when an avatar upload or auto-save replaces
    // the current user object in the auth store.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on user identity
  }, [user?.id]);

  const descriptionTooLong = profileDescription.length > MAX_PROFILE_DESCRIPTION_LEN;
  const nameMissing = !profileName.trim();

  const draft = useMemo(
    () => ({ name: profileName, profileDescription }),
    [profileDescription, profileName],
  );
  const savedDraft = useMemo(
    () => ({
      name: user?.name ?? "",
      profileDescription: user?.profile_description ?? "",
    }),
    [user?.name, user?.profile_description],
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const persist = useCallback((patch: Parameters<typeof owner.api.updateMe>[0]) => {
    const operation = (async () => {
      if (!isPersonalSettingsOwnerCurrent(owner)) throw new DOMException("Personal settings session changed", "AbortError");
      pendingWrites.current += 1;
      try {
        const updated = await owner.api.updateMe(patch);
        if (!isPersonalSettingsOwnerCurrent(owner)) throw new DOMException("Personal settings session changed", "AbortError");
        setUser(updated);
      } finally {
        pendingWrites.current -= 1;
      }
    })();
    onPendingSave?.(operation);
    return operation;
  }, [onPendingSave, owner, setUser]);
  const saveProfile = useCallback(
    async (next: ProfileDraft) => {
      await persist({
        name: next.name,
        profile_description: next.profileDescription,
      });
    },
    [persist],
  );
  const autoSave = useAutoSave({
    value: draft,
    savedValue: savedDraft,
    onSave: saveProfile,
    onSuccess: () => {
      if (isPersonalSettingsOwnerCurrent(owner)) toast.success(t(($) => $.account.toast_profile_updated), {
        id: "settings-auto-save",
      });
    },
    onError: (error) => {
      if (isPersonalSettingsOwnerCurrent(owner)) toast.error(
        error instanceof Error
          ? error.message
          : t(($) => $.account.toast_profile_failed),
      );
    },
    enabled: !!user && !nameMissing && !descriptionTooLong,
    isEqual: profilesEqual,
  });
  const { saveNow, cancelPending } = autoSave;
  useLayoutEffect(() => {
    const guard: ProfileLeaveGuard = {
      save: async () => {
        if (leavingRef.current || avatarPending.current || !isPersonalSettingsOwnerCurrent(owner)) return false;
        leavingRef.current = true;
        setLeaving(true);
        try {
          // Always enter serialization: equality alone misses A → pending B → A.
          return await saveNow(draftRef.current);
        } finally {
          leavingRef.current = false;
          setLeaving(false);
        }
      },
      discard: () => {
        if (pendingWrites.current > 0 || leavingRef.current) return false;
        cancelPending();
        return true;
      },
      cancelUnissued: cancelPending,
    };
    onLeaveGuardChange?.(guard);
    return () => onLeaveGuardChange?.(null);
  }, [cancelPending, onLeaveGuardChange, owner, saveNow]);

  return (
    <SettingsTab introduction={introduction} title={t(($) => $.page.tabs.profile)}>
      <SettingsSection
        title={t(($) => $.account.section_profile)}
        action={
          (nameMissing || descriptionTooLong) && !profilesEqual(draft, savedDraft) ? (
            <span role="status" className="text-caption text-muted-foreground">
              {t(($) => $.auto_save.unsaved)}
            </span>
          ) : <SettingsSaveState
            status={autoSave.status}
            savingLabel={t(($) => $.auto_save.saving)}
            savedLabel={t(($) => $.auto_save.saved)}
            errorLabel={t(($) => $.auto_save.failed)}
          />
        }
      >
        <SettingsCard>
          <SettingsRow
            label={t(($) => $.account.avatar_label)}
            description={t(($) => $.account.click_avatar_hint)}
            size="none"
          >
            <div className="flex justify-start sm:justify-end">
              <AvatarUploadControl
                variant="user"
                value={user?.avatar_url ?? null}
                name={user?.name ?? ""}
                size={64}
                disabled={leaving}
                isCurrent={() => isPersonalSettingsOwnerCurrent(owner)}
                onUploaded={async (url) => {
                  avatarPending.current = true;
                  try {
                    await persist({ avatar_url: url });
                    if (!isPersonalSettingsOwnerCurrent(owner)) throw new DOMException("Personal settings session changed", "AbortError");
                    toast.success(t(($) => $.account.toast_avatar_updated), {
                      id: "settings-auto-save",
                    });
                  } catch (error) {
                    if (isPersonalSettingsOwnerCurrent(owner)) toast.error(
                      error instanceof Error
                        ? error.message
                        : t(($) => $.account.toast_avatar_failed),
                    );
                    throw error;
                  } finally {
                    avatarPending.current = false;
                  }
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow
            label={t(($) => $.account.name_label)}
            htmlFor={nameInputId}
            required
            size="text"
          >
            <div>
              <Input
                id={nameInputId}
                type="text"
                name="profile-name"
                autoComplete="name"
                aria-label={t(($) => $.account.name_label)}
                required
                aria-invalid={nameMissing}
                aria-describedby={nameMissing ? nameErrorId : undefined}
                value={profileName}
                disabled={leaving}
                onChange={(event) => { if (!leavingRef.current) setProfileName(event.target.value); }}
                onBlur={autoSave.flush}
              />
              {nameMissing && (
                <p id={nameErrorId} role="alert" className="mt-1 text-caption text-destructive">
                  {t(($) => $.account.name_required)}
                </p>
              )}
            </div>
          </SettingsRow>

          <SettingsRow
            label={t(($) => $.account.profile_description_label)}
            description={t(($) => $.account.profile_description_hint)}
            size="text"
            align="start"
          >
            <div>
              <Textarea
                name="profile-description"
                autoComplete="off"
                aria-label={t(($) => $.account.profile_description_label)}
                value={profileDescription}
                disabled={leaving}
                onChange={(event) => { if (!leavingRef.current) setProfileDescription(event.target.value); }}
                onBlur={autoSave.flush}
                placeholder={t(($) => $.account.profile_description_placeholder)}
                rows={5}
                maxLength={MAX_PROFILE_DESCRIPTION_LEN}
                aria-invalid={descriptionTooLong}
                className="resize-y"
              />
              <div className="mt-1 flex justify-end text-caption text-muted-foreground">
                <span
                  className={descriptionTooLong ? "text-destructive shrink-0" : "shrink-0"}
                  aria-live="polite"
                >
                  {profileDescription.length}/{MAX_PROFILE_DESCRIPTION_LEN}
                </span>
              </div>
              {descriptionTooLong ? (
                <p className="mt-1 text-caption text-destructive">
                  {t(($) => $.account.profile_description_too_long, {
                    max: MAX_PROFILE_DESCRIPTION_LEN,
                    count: profileDescription.length,
                  })}
                </p>
              ) : null}
            </div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </SettingsTab>
  );
}
