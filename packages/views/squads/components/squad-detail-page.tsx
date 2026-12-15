"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { useWorkspaceId } from "@multica/core/hooks";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { isImeComposing } from "@multica/core/utils";
import { getShortcut, shortcutMatchesEvent } from "@multica/core/shortcuts";
import { PageLoading } from "../../common/page-loading";
import { useTimeAgo } from "../../i18n";
import { agentListOptions, memberListOptions, squadDetailOptions, squadMembersOptions, squadMemberStatusOptions, workspaceKeys } from "@multica/core/workspace/queries";
import { useNavigation } from "../../navigation";
import { AppLink } from "../../navigation";
import { BreadcrumbHeader } from "../../layout/breadcrumb-header";
import { PageHeader } from "../../layout/page-header";
import { Users, Plus, Trash2, ArrowUpRight, Crown, Loader2, Pencil, FileText, Save } from "lucide-react";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@multica/ui/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { SquadAvatar } from "../../common/squad-avatar";
import { ActorAvatar } from "../../common/actor-avatar";
import { AvatarUploadControl } from "../../common/avatar-upload-control";
import { ContentEditor, type ContentEditorRef } from "../../editor/content-editor";
import { ReadonlyContent } from "../../editor/readonly-content";
import { getSquadQueryState, SquadQueryFeedback } from "./squad-query-feedback";
import {
  PickerItem,
  PickerSection,
  PickerEmpty,
} from "../../issues/components/pickers/property-picker";
import { ChevronDown, UserPlus } from "lucide-react";
import { toast } from "sonner";
import type { Squad, SquadMember, SquadMemberStatus, SquadMemberStatusValue, Agent, MemberWithUser } from "@multica/core/types";
import { useT } from "../../i18n";
import { matchesPinyin } from "../../editor/extensions/pinyin-match";

export function SquadDetailPage() {
  const { t } = useT("squads");
  const workspace = useCurrentWorkspace();
  const wsId = useWorkspaceId();
  const p = useWorkspacePaths();
  const { pathname, push } = useNavigation();
  const queryClient = useQueryClient();
  const squadId = pathname.split("/").pop() ?? "";

  const squadQuery = useQuery({
    ...squadDetailOptions(wsId, squadId),
    enabled: !!workspace?.id && !!squadId,
  });
  const squadState = getSquadQueryState(squadQuery);
  const { refetch: refetchSquad } = squadQuery;
  const squad = squadState.hasData ? squadQuery.data : undefined;

  const membersQuery = useQuery({
    ...squadMembersOptions(wsId, squadId),
    enabled: !!workspace?.id && !!squadId,
  });
  const membersState = getSquadQueryState(membersQuery);
  const { refetch: refetchMembers } = membersQuery;
  const members = membersState.hasData ? membersQuery.data ?? [] : [];

  // Per-squad working/idle/offline + active-issue snapshot. WS task / agent /
  // daemon events invalidate this via use-realtime-sync; the staleTime is a
  // tab-focus safety net. Indexed by member_id so SquadMembersTab can look up
  // its row in O(1).
  const { data: memberStatusResp } = useQuery({
    ...squadMemberStatusOptions(wsId, squadId),
    enabled: !!workspace?.id && !!squadId,
  });
  const memberStatusById = useMemo(() => {
    const map = new Map<string, SquadMemberStatus>();
    for (const s of memberStatusResp?.members ?? []) map.set(s.member_id, s);
    return map;
  }, [memberStatusResp]);

  const agentsQuery = useQuery(agentListOptions(wsId));
  const workspaceMembersQuery = useQuery(memberListOptions(wsId));
  const agentsState = getSquadQueryState(agentsQuery);
  const workspaceMembersState = getSquadQueryState(workspaceMembersQuery);
  const agents = agentsState.hasData ? agentsQuery.data ?? [] : [];
  const wsMembers = workspaceMembersState.hasData ? workspaceMembersQuery.data ?? [] : [];

  const currentUser = useAuthStore((s) => s.user);
  const myRole = currentUser ? wsMembers.find((member) => member.user_id === currentUser.id)?.role ?? null : null;
  const isWorkspaceAdmin = myRole === "owner" || myRole === "admin";
  // Per-squad management gate: workspace owner/admin manage every squad; the
  // creator manages the squads they created. Mirrors canManageSquad in
  // server/internal/handler/squad.go so editable controls appear exactly when
  // the API will accept the write, and everyone else gets a read-only view
  // instead of controls that 403 (MUL-4223).
  const canManage =
    workspaceMembersState.hasData &&
    (isWorkspaceAdmin || (!!currentUser && squad?.creator_id === currentUser.id));

  const [showAddMember, setShowAddMember] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    if (canManage) return;
    // Permission recovery must not revive an old mutating confirmation.
    setShowAddMember(false);
    setConfirmArchive(false);
  }, [canManage]);

  const updateSquadMut = useMutation({
    mutationFn: (data: { name?: string; description?: string; instructions?: string; avatar_url?: string; leader_id?: string }) => api.updateSquad(squadId, data),
    onSuccess: (updated) => {
      queryClient.setQueryData(squadDetailOptions(updated.workspace_id, updated.id).queryKey, updated);
      refetchSquad();
      refetchMembers();
      queryClient.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) });
    },
  });

  const addMemberMut = useMutation({
    mutationFn: (input: { type: "agent" | "member"; id: string; role?: string }) =>
      api.addSquadMember(squadId, {
        member_type: input.type,
        member_id: input.id,
        role: input.role?.trim() || undefined,
      }),
    onSuccess: () => { refetchMembers(); toast.success(t(($) => $.toasts.member_added)); },
    onError: (err) =>
      toast.error(err instanceof Error && err.message ? err.message : t(($) => $.toasts.member_add_failed)),
  });

  const removeMemberMut = useMutation({
    mutationFn: (m: SquadMember) => api.removeSquadMember(squadId, { member_type: m.member_type, member_id: m.member_id }),
    onSuccess: () => { refetchMembers(); toast.success(t(($) => $.toasts.member_removed)); },
    onError: (err) =>
      toast.error(err instanceof Error && err.message ? err.message : t(($) => $.toasts.member_remove_failed)),
  });

  const updateRoleMut = useMutation({
    mutationFn: (input: { member: SquadMember; role: string }) =>
      api.updateSquadMemberRole(squadId, {
        member_type: input.member.member_type,
        member_id: input.member.member_id,
        role: input.role,
      }),
    onSuccess: () => { refetchMembers(); toast.success(t(($) => $.toasts.role_updated)); },
    onError: (err) =>
      toast.error(err instanceof Error && err.message ? err.message : t(($) => $.toasts.role_update_failed)),
  });

  const setLeaderMut = useMutation({
    mutationFn: (agentId: string) => api.updateSquad(squadId, { leader_id: agentId }),
    onSuccess: () => {
      refetchSquad();
      refetchMembers();
      queryClient.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) });
      toast.success(t(($) => $.toasts.leader_updated));
    },
    onError: (err) =>
      toast.error(err instanceof Error && err.message ? err.message : t(($) => $.toasts.leader_update_failed)),
  });

  const deleteMut = useMutation({
    mutationFn: () => api.deleteSquad(squadId),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) }); push(p.squads()); toast.success(t(($) => $.archive_dialog.success)); },
    onError: (err) =>
      toast.error(err instanceof Error && err.message ? err.message : t(($) => $.toasts.archive_failed)),
  });

  const getEntityName = (type: string, id: string) => {
    if (type === "agent") return agents.find((a: Agent) => a.id === id)?.name ?? id.slice(0, 8);
    return wsMembers.find((m) => m.user_id === id)?.name ?? id.slice(0, 8);
  };

  if (!squad && squadState.failed) {
    const message = squadQuery.error instanceof ApiError && !squadQuery.error.isStaleAuthResponse
      ? squadQuery.error.status === 404 ? t(($) => $.recovery.not_found)
        : [401, 403].includes(squadQuery.error.status) ? t(($) => $.recovery.access_denied)
          : t(($) => $.recovery.detail_error)
      : t(($) => $.recovery.detail_error);
    return <div className="flex min-h-0 flex-1 flex-col">
      <BreadcrumbHeader segments={[{ href: p.squads(), label: t(($) => $.page.title) }]} leaf={t(($) => $.profile_card.unavailable)} />
      <div className="p-6"><SquadQueryFeedback query={squadQuery} loadingMessage={t(($) => $.recovery.loading)} errorMessage={message} /></div>
    </div>;
  }
  if (!squad) {
    return <PageLoading label={t(($) => $.recovery.loading)}><SquadDetailSkeleton /></PageLoading>;
  }

  const availableAgents = agents.filter((a: Agent) => !a.archived_at && !members.some((m) => m.member_type === "agent" && m.member_id === a.id));
  const availableMembers = wsMembers.filter((m) => !members.some((sm) => sm.member_type === "member" && sm.member_id === m.user_id));
  const isLeader = (m: SquadMember) => m.member_type === "agent" && squad.leader_id === m.member_id;
  const isArchived = (m: SquadMember) =>
    m.member_type === "agent" && !!agents.find((a: Agent) => a.id === m.member_id)?.archived_at;

  const initials = squad.name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <BreadcrumbHeader
        segments={[{ href: p.squads(), label: t(($) => $.page.title) }]}
        leaf={
          <>
            <SquadHeaderAvatar squad={squad} initials={initials} />
            <h1 className="truncate text-body font-medium text-foreground">{squad.name}</h1>
          </>
        }
        actions={
          canManage ? (
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirmArchive(true)}>
              <Trash2 className="size-3.5 mr-1" />
              {t(($) => $.inspector.archive_button)}
            </Button>
          ) : null
        }
      />

      {squadState.failed && <div className="px-6 py-3"><SquadQueryFeedback query={squadQuery} loadingMessage={t(($) => $.recovery.loading)} errorMessage={t(($) => $.recovery.detail_error)} refreshMessage={t(($) => $.recovery.detail_refresh_error)} /></div>}
      {(!workspaceMembersState.hasData || workspaceMembersState.failed) && <div className="px-6 py-3"><SquadQueryFeedback query={workspaceMembersQuery} loadingMessage={t(($) => $.recovery.workspace_members_loading)} errorMessage={t(($) => $.recovery.workspace_members_error)} /></div>}

      {/* Two-column grid mirrors agent-detail-page: left inspector (identity +
          properties + leader), right pane with tabs (Members | Instructions).
          Mobile collapses to stacked single column. */}
      <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto p-3 md:grid md:grid-cols-[280px_minmax(0,1fr)] md:gap-4 md:overflow-hidden md:p-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        <SquadDetailInspector
          squad={squad}
          memberCount={membersState.hasData ? members.length : null}
          leaderName={getEntityName("agent", squad.leader_id)}
          creatorName={getEntityName("member", squad.creator_id)}
          canManage={canManage}
          onUploadAvatar={(url) => updateSquadMut.mutateAsync({ avatar_url: url })}
          onRename={async (next) => { await updateSquadMut.mutateAsync({ name: next.trim() }); }}
          onUpdateDescription={async (next) => { await updateSquadMut.mutateAsync({ description: next }); }}
        />

        <SquadOverviewPane
          key={squad.id}
          squad={squad}
          members={members}
          membersReady={membersState.hasData}
          membersFeedback={<SquadQueryFeedback query={membersQuery} loadingMessage={t(($) => $.recovery.members_loading)} errorMessage={t(($) => $.recovery.members_error)} />}
          memberStatusById={memberStatusById}
          canManage={canManage}
          isLeader={isLeader}
          isArchived={isArchived}
          getEntityName={getEntityName}
          onAddMemberClick={() => setShowAddMember(true)}
          createAgentHref={canManage ? `${p.newAgent()}?squad=${encodeURIComponent(squadId)}` : undefined}
          onSetLeader={(id) => setLeaderMut.mutate(id)}
          onRemoveMember={(m) => removeMemberMut.mutate(m)}
          onUpdateRole={async (m, role) => { await updateRoleMut.mutateAsync({ member: m, role }); }}
          onSaveInstructions={async (next) => {
            try {
              await updateSquadMut.mutateAsync({ instructions: next });
              toast.success(t(($) => $.toasts.instructions_saved));
            } catch (error) {
              toast.error(error instanceof Error && error.message ? error.message : t(($) => $.name_editor.save_failed));
              throw error;
            }
          }}
          setLeaderPending={setLeaderMut.isPending}
        />
      </div>

      {showAddMember && membersState.hasData && canManage && (
        <AddMemberDialog
          availableMembers={availableMembers}
          availableAgents={availableAgents}
          candidatesReady={agentsState.hasData && workspaceMembersState.hasData}
          feedback={<>
            <SquadQueryFeedback query={agentsQuery} loadingMessage={t(($) => $.recovery.agents_loading)} errorMessage={t(($) => $.recovery.agents_error)} />
            <SquadQueryFeedback query={workspaceMembersQuery} loadingMessage={t(($) => $.recovery.workspace_members_loading)} errorMessage={t(($) => $.recovery.workspace_members_error)} />
          </>}
          onClose={() => setShowAddMember(false)}
          onSubmit={async (input) => { await addMemberMut.mutateAsync(input); }}
        />
      )}

      {confirmArchive && canManage && (
        <AlertDialog
          open
          onOpenChange={(v) => { if (!v && !deleteMut.isPending) setConfirmArchive(false); }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.archive_dialog.title)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => $.archive_dialog.description, { name: squad.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteMut.isPending}>
                {t(($) => $.archive_dialog.cancel)}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => deleteMut.mutate()}
                disabled={deleteMut.isPending}
                className="bg-destructive text-white hover:bg-destructive/90"
              >
                {deleteMut.isPending
                  ? t(($) => $.archive_dialog.archiving)
                  : t(($) => $.archive_dialog.confirm)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

// Initial-load skeleton — mirrors the two-column layout of the loaded page
// (left inspector + right tabs panel) so the swap to real content doesn't
// shift layout. Column widths match the md:/lg: breakpoints used below.
function SquadDetailSkeleton() {
  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <PageHeader>
        <Skeleton className="h-5 w-48" />
      </PageHeader>
      <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto p-3 md:grid md:grid-cols-[280px_minmax(0,1fr)] md:gap-4 md:overflow-hidden md:p-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4 rounded-lg border p-5">
          <Skeleton className="h-16 w-16 rounded-full" />
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-3 w-full" />
          <div className="space-y-2">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
        <div className="flex flex-col gap-4 rounded-lg border p-6">
          <div className="flex items-center gap-4">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-24" />
          </div>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-4/6" />
        </div>
      </div>
    </div>
  );
}

function SquadHeaderAvatar({ squad, initials }: { squad: Squad; initials: string }) {
  return <SquadAvatar name={squad.name} initials={initials} avatarUrl={resolvePublicFileUrl(squad.avatar_url)} templateKey={squad.template_key} size="sm" />;
}

function SquadStaticAvatar({ squad, initials }: { squad: Squad; initials: string }) {
  return <SquadAvatar name={squad.name} initials={initials} avatarUrl={resolvePublicFileUrl(squad.avatar_url)} templateKey={squad.template_key} size="2xl" />;
}

// Inline name editor — reveals a Pencil affordance on hover, opens a small
// popover with a single-line input. Mirrors the NameAndDescription editor
// in the agent inspector.
function SquadNameEditor({
  value,
  onSave,
}: {
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const { t } = useT("squads");
  return (
    <InlineEditPopover
      value={value}
      onSave={onSave}
      title={t(($) => $.name_editor.title)}
      placeholder={t(($) => $.name_editor.placeholder)}
      validate={(v) =>
        v.trim().length > 0 ? null : t(($) => $.name_editor.required)
      }
    >
      {(triggerProps) => (
        <button
          type="button"
          {...triggerProps}
          className="group -mx-1 inline-flex items-center gap-1.5 self-start rounded px-1 text-left text-title font-semibold leading-tight transition-colors hover:bg-accent/50"
        >
          <span>{value}</span>
          <Pencil className="h-3.5 w-3.5 shrink-0 text-transparent transition-colors group-hover:text-muted-foreground" />
        </button>
      )}
    </InlineEditPopover>
  );
}

function InlineEditPopover({
  value,
  onSave,
  title,
  placeholder,
  validate,
  children,
}: {
  value: string;
  onSave: (next: string) => Promise<void>;
  title: string;
  placeholder?: string;
  validate?: (v: string) => string | null;
  children: (triggerProps: { onClick: (e: React.MouseEvent) => void }) => ReactNode;
}) {
  const { t } = useT("squads");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(value);
      setError(null);
    }
  }, [open, value]);

  const commit = async () => {
    const err = validate?.(draft) ?? null;
    if (err) {
      setError(err);
      return;
    }
    if (draft === value) {
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(draft);
      setOpen(false);
      toast.success(t(($) => $.name_editor.saved));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t(($) => $.name_editor.save_failed));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={children({ onClick: () => setOpen(true) }) as React.ReactElement}
      />
      <PopoverContent align="start" className="w-72 p-3">
        <div className="space-y-2">
          <p className="text-caption font-medium">{title}</p>
          <Input
            autoFocus
            aria-label={title}
            aria-invalid={!!error || undefined}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (error) setError(null);
            }}
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
                return;
              }
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void commit();
              }
            }}
            className="h-8"
          />
          {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={saving}>
              {t(($) => $.name_editor.cancel)}
            </Button>
            <Button size="sm" onClick={() => void commit()} disabled={saving || draft === value}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t(($) => $.name_editor.save)}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Two-step add-member dialog (mirrors CreateAgentDialog's compact layout):
// 1) pick a target — Members + Agents in one searchable popover, each row
//    with an avatar so visual recognition matches the issue assignee picker;
// 2) optionally describe the role they'll play in this squad. Description
//    lives here (not on the picker) because role is per-squad context that
//    only makes sense at the moment of joining.
function AddMemberDialog({
  availableMembers,
  availableAgents,
  candidatesReady,
  feedback,
  onClose,
  onSubmit,
}: {
  availableMembers: MemberWithUser[];
  availableAgents: Agent[];
  candidatesReady: boolean;
  feedback: ReactNode;
  onClose: () => void;
  onSubmit: (input: { type: "agent" | "member"; id: string; role?: string }) => Promise<void>;
}) {
  const { t } = useT("squads");
  const dialogId = useId();
  const [target, setTarget] = useState<{ type: "agent" | "member"; id: string; name: string } | null>(null);
  const [role, setRole] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFilter, setPickerFilter] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const query = pickerFilter.trim().toLowerCase();
  const filteredMembers = availableMembers.filter((m) => m.name.toLowerCase().includes(query) || matchesPinyin(m.name, query));
  const filteredAgents = availableAgents.filter((a) => a.name.toLowerCase().includes(query) || matchesPinyin(a.name, query));

  const canSubmit = !!target && !submitting && candidatesReady;

  const handleSubmit = async () => {
    if (!target || !canSubmit) return;
    setSubmitting(true);
    try {
      await onSubmit({ type: target.type, id: target.id, role });
      onClose();
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(($) => $.add_member_dialog.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.add_member_dialog.description)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 min-w-0">
          {feedback}
          <div>
            <Label htmlFor={`${dialogId}-member`} required className="text-caption text-muted-foreground">{t(($) => $.add_member_dialog.label_member)}</Label>
            <Popover open={pickerOpen} onOpenChange={(v) => { setPickerOpen(v); if (!v) setPickerFilter(""); }}>
              <PopoverTrigger id={`${dialogId}-member`} aria-required="true" className="flex w-full min-w-0 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 mt-1 text-left text-body transition-colors hover:bg-muted">
                {target ? (
                  <ActorAvatar actorType={target.type} actorId={target.id} size="sm" />
                ) : (
                  <UserPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">
                    {target?.name ?? t(($) => $.add_member_dialog.select_target)}
                  </div>
                  {target && (
                    <div className="truncate text-caption text-muted-foreground">
                      {t(($) => $.member_type[target.type])}
                    </div>
                  )}
                </div>
                <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${pickerOpen ? "rotate-180" : ""}`} />
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[var(--anchor-width)] p-0">
                <div className="px-2 py-1.5 border-b">
                  <input
                    autoFocus
                    type="text"
                    value={pickerFilter}
                    onChange={(e) => setPickerFilter(e.target.value)}
                    placeholder={t(($) => $.add_member_dialog.search_placeholder)}
                    className="w-full bg-transparent text-body placeholder:text-muted-foreground outline-none"
                  />
                </div>
                <div className="p-1 max-h-72 overflow-y-auto">
                  {filteredMembers.length > 0 && (
                    <PickerSection label={t(($) => $.add_member_dialog.members_section)}>
                      {filteredMembers.map((m) => (
                        <PickerItem
                          key={m.user_id}
                          selected={target?.type === "member" && target.id === m.user_id}
                          onClick={() => {
                            setTarget({ type: "member", id: m.user_id, name: m.name });
                            setPickerOpen(false);
                            setPickerFilter("");
                          }}
                        >
                          <ActorAvatar actorType="member" actorId={m.user_id} size="sm" />
                          <span>{m.name}</span>
                        </PickerItem>
                      ))}
                    </PickerSection>
                  )}
                  {filteredAgents.length > 0 && (
                    <PickerSection label={t(($) => $.add_member_dialog.agents_section)}>
                      {filteredAgents.map((a) => (
                        <PickerItem
                          key={a.id}
                          selected={target?.type === "agent" && target.id === a.id}
                          onClick={() => {
                            setTarget({ type: "agent", id: a.id, name: a.name });
                            setPickerOpen(false);
                            setPickerFilter("");
                          }}
                        >
                          <ActorAvatar actorType="agent" actorId={a.id} size="sm" showStatusDot />
                          <span>{a.name}</span>
                        </PickerItem>
                      ))}
                    </PickerSection>
                  )}
                  {candidatesReady && filteredMembers.length === 0 && filteredAgents.length === 0 && <PickerEmpty />}
                </div>
              </PopoverContent>
            </Popover>
          </div>

          <div>
            <Label htmlFor={`${dialogId}-role`} className="text-caption text-muted-foreground">
              {t(($) => $.add_member_dialog.label_role)}{" "}
              <span className="text-muted-foreground">{t(($) => $.add_member_dialog.label_optional)}</span>
            </Label>
            <Input
              id={`${dialogId}-role`}
              type="text"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder={t(($) => $.add_member_dialog.role_placeholder)}
              className="mt-1"
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter" && canSubmit) void handleSubmit();
              }}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t(($) => $.add_member_dialog.cancel)}</Button>
          <Button onClick={() => void handleSubmit()} disabled={!canSubmit}>
            {submitting ? <Loader2 className="size-3.5 animate-spin" /> : t(($) => $.add_member_dialog.add)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Inline click-to-edit role line. Renders the current role as muted text;
// click (or click the placeholder when empty) to swap in an input that
// commits on blur / Enter and cancels on Escape. Avoids opening a modal
// for what is usually a one-word change.
function RoleEditor({ value, onSave }: { value: string; onSave: (next: string) => Promise<void> }) {
  const { t } = useT("squads");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (!editing) setDraft(value); }, [value, editing]);

  const commit = async () => {
    const next = draft.trim();
    if (next === value.trim()) { setEditing(false); return; }
    setSaving(true);
    try {
      await onSave(next);
      setEditing(false);
    } catch {
      // toast handled by mutation
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <Input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === "Enter") void commit();
          else if (e.key === "Escape") { setDraft(value); setEditing(false); }
        }}
        disabled={saving}
        placeholder={t(($) => $.role_editor.placeholder)}
        className="h-6 mt-0.5 text-caption px-1.5"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="text-caption text-muted-foreground mt-0.5 text-left hover:text-foreground transition-colors"
    >
      {value || <span className="italic opacity-60">{t(($) => $.role_editor.empty)}</span>}
    </button>
  );
}

// ---------------------------------------------------------------------------
// SquadDetailInspector — left 320px column, mirrors AgentDetailInspector.
// Holds identity (avatar / name / description) + leader / member count /
// timestamps. All inline-editable.
// ---------------------------------------------------------------------------
function SquadDetailInspector({
  squad,
  memberCount,
  leaderName,
  creatorName,
  canManage,
  onUploadAvatar,
  onRename,
  onUpdateDescription,
}: {
  squad: Squad;
  memberCount: number | null;
  leaderName: string;
  creatorName: string;
  // When false the identity block renders as static text (no avatar upload,
  // no rename/description popovers) — the viewer can read the squad but not
  // edit it. Mirrors the agent inspector's `canEdit` read-only treatment.
  canManage: boolean;
  onUploadAvatar: (url: string) => Promise<unknown>;
  onRename: (next: string) => Promise<void>;
  onUpdateDescription: (next: string) => Promise<void>;
}) {
  const { t } = useT("squads");
  const timeAgo = useTimeAgo();
  const initials = squad.name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  return (
    <aside className="flex w-full flex-col rounded-lg border bg-background md:h-full md:min-h-0 md:overflow-y-auto">
      {/* Identity */}
      <div className="flex flex-col gap-3 border-b px-5 pb-5 pt-5">
        {canManage ? (
          <>
            <AvatarUploadControl
              preview={<SquadStaticAvatar squad={squad} initials={initials} />}
              size={56}
              variant="squad"
              value={squad.avatar_url ?? null}
              name={squad.name}
              onUploaded={onUploadAvatar}
            />
            <div className="flex flex-col gap-1">
              <SquadNameEditor value={squad.name} onSave={onRename} />
              <SquadDescriptionEditor
                value={squad.description ?? ""}
                onSave={onUpdateDescription}
              />
            </div>
          </>
        ) : (
          <>
            <SquadStaticAvatar squad={squad} initials={initials} />
            <div className="flex flex-col gap-1">
              <span className="text-title font-semibold leading-tight">{squad.name}</span>
              {squad.description ? (
                <span className="text-caption leading-relaxed text-muted-foreground">
                  {squad.description}
                </span>
              ) : (
                <span className="text-caption italic leading-relaxed text-muted-foreground">
                  {t(($) => $.description_dialog.placeholder_empty)}
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {/* Details — read-only */}
      <div className="border-b px-5 py-4">
        <div className="mb-1 -mx-2 px-2 text-micro font-medium uppercase tracking-wider text-muted-foreground">
          {t(($) => $.inspector.details_section)}
        </div>
        <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
          <InspectorRow label={t(($) => $.details.leader)}>
            <span className="flex min-w-0 items-center gap-1.5">
              <ActorAvatar actorType="agent" actorId={squad.leader_id} size="xs" />
              <span className="truncate">{leaderName}</span>
            </span>
          </InspectorRow>
          <InspectorRow label={t(($) => $.details.members)}>
            <span className="text-muted-foreground tabular-nums">{memberCount ?? t(($) => $.recovery.unknown_count)}</span>
          </InspectorRow>
          <InspectorRow label={t(($) => $.details.created_by)}>
            <span className="flex min-w-0 items-center gap-1.5">
              <ActorAvatar actorType="member" actorId={squad.creator_id} size="xs" />
              <span className="truncate">{creatorName}</span>
            </span>
          </InspectorRow>
          <InspectorRow label={t(($) => $.details.created)}>
            <span className="text-muted-foreground">{timeAgo(squad.created_at)}</span>
          </InspectorRow>
          <InspectorRow label={t(($) => $.details.updated)}>
            <span className="text-muted-foreground">{timeAgo(squad.updated_at)}</span>
          </InspectorRow>
        </div>
      </div>
    </aside>
  );
}

function InspectorRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="px-2 py-1 text-caption text-muted-foreground">{label}</div>
      <div className="min-w-0 px-2 py-1 text-caption">{children}</div>
    </>
  );
}

// Click-to-edit description editor for the inspector. Mirrors
// agent-detail-inspector's DescriptionEditor: opens a modal with a textarea
// (enough room for multi-paragraph descriptions); the inline trigger shows
// the current value (or a placeholder) with a hover-revealed Pencil.
function SquadDescriptionEditor({
  value,
  onSave,
}: {
  value: string;
  onSave: (next: string) => Promise<void>;
}) {
  const { t } = useT("squads");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group -mx-1 inline-flex items-start gap-1.5 self-start rounded px-1 text-left text-caption leading-relaxed transition-colors hover:bg-accent/50"
      >
        {value ? (
          <span className="text-muted-foreground">{value}</span>
        ) : (
          <span className="italic text-muted-foreground">{t(($) => $.description_dialog.placeholder_empty)}</span>
        )}
        <Pencil className="mt-0.5 h-3 w-3 shrink-0 text-transparent transition-colors group-hover:text-muted-foreground" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl">
          {open && (
            <SquadDescriptionEditorBody
              initialValue={value}
              onSave={onSave}
              onClose={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SquadDescriptionEditorBody({
  initialValue,
  onSave,
  onClose,
}: {
  initialValue: string;
  onSave: (next: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useT("squads");
  const [draft, setDraft] = useState(initialValue);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const dirty = draft !== initialValue;

  const commit = async () => {
    if (savingRef.current) return;
    if (!dirty) { onClose(); return; }
    savingRef.current = true;
    setSaving(true);
    try {
      await onSave(draft);
      onClose();
    } catch {
      // toast handled by parent's mutation
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(($) => $.description_dialog.title)}</DialogTitle>
      </DialogHeader>
      <textarea
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        aria-label={t(($) => $.description_dialog.title)}
        placeholder={t(($) => $.description_dialog.responsibility_placeholder)}
        rows={6}
        onKeyDown={(e) => {
          if (e.key === "Escape") { onClose(); return; }
          if (e.defaultPrevented || e.repeat || isImeComposing(e)) return;
          if (shortcutMatchesEvent(getShortcut("send"), e.nativeEvent)) {
            e.preventDefault();
            void commit();
          }
        }}
        className="min-h-60 w-full flex-1 resize-y rounded-md border border-input bg-transparent px-3 py-2 text-body outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring group-data-[maximized=true]/popup:resize-none"
      />
      <DialogFooter>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>{t(($) => $.description_dialog.cancel)}</Button>
        <Button size="sm" onClick={() => void commit()} disabled={saving || !dirty}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t(($) => $.description_dialog.save)}
        </Button>
      </DialogFooter>
    </>
  );
}

// ---------------------------------------------------------------------------
// SquadOverviewPane — right column with two tabs (Members | Instructions).
// Mirrors AgentOverviewPane: dirty-guard via AlertDialog when switching tabs
// with unsaved Instructions.
// ---------------------------------------------------------------------------
type SquadDetailTab = "members" | "instructions";

const squadDetailTabs: { id: SquadDetailTab; icon: typeof FileText }[] = [
  { id: "members", icon: Users },
  { id: "instructions", icon: FileText },
];

function SquadOverviewPane({
  squad,
  members,
  membersReady,
  membersFeedback,
  memberStatusById,
  canManage,
  isLeader,
  isArchived,
  getEntityName,
  onAddMemberClick,
  createAgentHref,
  onSetLeader,
  onRemoveMember,
  onUpdateRole,
  onSaveInstructions,
  setLeaderPending,
}: {
  squad: Squad;
  members: SquadMember[];
  membersReady: boolean;
  membersFeedback: ReactNode;
  memberStatusById: Map<string, SquadMemberStatus>;
  // Gates every mutating control in the Members and Instructions tabs. When
  // false the tabs render read-only (no add/remove/leader/role edits, no
  // Save). See canManageSquad in server/internal/handler/squad.go.
  canManage: boolean;
  isLeader: (m: SquadMember) => boolean;
  isArchived: (m: SquadMember) => boolean;
  getEntityName: (type: string, id: string) => string;
  onAddMemberClick: () => void;
  // Optional — only passed when the current user can manage the squad
  // (workspace owner/admin or the creator). Hidden otherwise so viewers
  // don't see a button they can't action.
  createAgentHref?: string;
  onSetLeader: (agentId: string) => void;
  onRemoveMember: (m: SquadMember) => void;
  onUpdateRole: (m: SquadMember, role: string) => Promise<void>;
  onSaveInstructions: (next: string) => Promise<void>;
  setLeaderPending: boolean;
}) {
  const { t } = useT("squads");
  const [activeTab, setActiveTab] = useState<SquadDetailTab>("members");
  const [activeDirty, setActiveDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<SquadDetailTab | null>(null);

  const requestTabChange = (next: SquadDetailTab) => {
    if (next === activeTab) return;
    if (activeDirty) { setPendingTab(next); return; }
    setActiveTab(next);
  };

  const commitTabChange = () => {
    if (pendingTab) {
      setActiveTab(pendingTab);
      setActiveDirty(false);
      setPendingTab(null);
    }
  };

  return (
    <Tabs value={activeTab} onValueChange={(value) => {
      if (value === "members" || value === "instructions") requestTabChange(value);
    }} className="flex min-h-[60vh] flex-col gap-0 overflow-hidden rounded-lg border bg-background md:h-full md:min-h-0">
      <div className="shrink-0 overflow-x-auto border-b px-2 md:px-4">
        <TabsList variant="line" activateOnFocus={false} aria-label={squad.name} className="w-full justify-start gap-0 p-0 data-[orientation=horizontal]:h-auto">
        {squadDetailTabs.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className="h-auto flex-none rounded-none border-0 px-3 py-2.5 text-caption data-[orientation=horizontal]:after:bottom-0"
          >
            <tab.icon className="h-3.5 w-3.5" />
            {t(($) => $.detail_tabs[tab.id])}
          </TabsTrigger>
        ))}
        </TabsList>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
          <TabsContent value="members" className="flex h-full flex-col gap-3 p-4 md:p-6">
            {membersFeedback}
            {membersReady && <SquadMembersTab
              members={members}
              memberStatusById={memberStatusById}
              canManage={canManage}
              isLeader={isLeader}
              isArchived={isArchived}
              getEntityName={getEntityName}
              onAddMemberClick={onAddMemberClick}
              createAgentHref={createAgentHref}
              onSetLeader={onSetLeader}
              onRemoveMember={onRemoveMember}
              onUpdateRole={onUpdateRole}
              setLeaderPending={setLeaderPending}
            />}
          </TabsContent>
          <TabsContent value="instructions" className="flex h-full flex-col p-4 md:p-6">
            <SquadInstructionsTab
              squad={squad}
              canManage={canManage}
              onSave={onSaveInstructions}
              onDirtyChange={setActiveDirty}
            />
          </TabsContent>
      </div>

      {pendingTab !== null && (
        <AlertDialog open onOpenChange={(v) => { if (!v) setPendingTab(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.discard_changes_dialog.title)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => $.discard_changes_dialog.description)}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.discard_changes_dialog.keep_editing)}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={commitTabChange}>
                {t(($) => $.discard_changes_dialog.discard_button)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Tabs>
  );
}

// Visual config for the five squad member status buckets. Mirrors
// availabilityConfig + workloadConfig in packages/views/agents/presence.ts —
// same semantic tokens so a status dot here matches the agent page's dot.
// Unknown / null statuses (human members, server-side enum drift) render as
// a neutral muted pill; this is the "downgrade, don't crash" defense from
// CLAUDE.md > API Response Compatibility.
const SQUAD_STATUS_DOT_CLASS: Record<SquadMemberStatusValue, string> = {
  working: "bg-success",
  idle: "bg-muted-foreground/40",
  offline: "bg-muted-foreground/40",
  unstable: "bg-warning",
  archived: "bg-muted-foreground/40",
};

// Members tab body — re-uses the existing list/role editing patterns.
function SquadMembersTab({
  members,
  memberStatusById,
  canManage,
  isLeader,
  isArchived,
  getEntityName,
  onAddMemberClick,
  createAgentHref,
  onSetLeader,
  onRemoveMember,
  onUpdateRole,
  setLeaderPending,
}: {
  members: SquadMember[];
  memberStatusById: Map<string, SquadMemberStatus>;
  // When false, add/create/leader/remove controls and role editing are hidden;
  // the roster stays visible and read-only.
  canManage: boolean;
  isLeader: (m: SquadMember) => boolean;
  isArchived: (m: SquadMember) => boolean;
  getEntityName: (type: string, id: string) => string;
  onAddMemberClick: () => void;
  // Hidden for viewers who can't manage — see SquadOverviewPane.
  createAgentHref?: string;
  onSetLeader: (agentId: string) => void;
  onRemoveMember: (m: SquadMember) => void;
  onUpdateRole: (m: SquadMember, role: string) => Promise<void>;
  setLeaderPending: boolean;
}) {
  const { t } = useT("squads");
  const timeAgo = useTimeAgo();
  const p = useWorkspacePaths();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-body font-medium">{t(($) => $.members_tab.section_title)}</h3>
          <p className="text-caption text-muted-foreground mt-0.5">
            {t(($) => $.members_tab.section_count, { count: members.length })}
          </p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            {createAgentHref && (
              <Button
                size="sm"
                variant="outline"
                render={<AppLink href={createAgentHref} />}
                nativeButton={false}
              >
                <Plus className="size-3.5 mr-1.5" />
                {t(($) => $.members_tab.create_agent_button)}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={onAddMemberClick}>
              <Plus className="size-3.5 mr-1.5" />
              {t(($) => $.members_tab.add_member_button)}
            </Button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        {members.map((m) => {
          const status = memberStatusById.get(m.member_id);
          const statusValue = status?.status ?? null;
          const dotClass =
            statusValue && statusValue in SQUAD_STATUS_DOT_CLASS
              ? SQUAD_STATUS_DOT_CLASS[statusValue as keyof typeof SQUAD_STATUS_DOT_CLASS]
              : null;
          const statusLabel =
            statusValue === "working" ? t(($) => $.members_tab.status_working)
              : statusValue === "idle" ? t(($) => $.members_tab.status_idle)
              : statusValue === "offline" ? t(($) => $.members_tab.status_offline)
              : statusValue === "unstable" ? t(($) => $.members_tab.status_unstable)
              : statusValue === "archived" ? t(($) => $.members_tab.status_archived)
              : null;
          const activeIssues = status?.active_issues ?? [];
          const primaryIssue = activeIssues[0];
          const extraIssueCount = Math.max(0, activeIssues.length - 1);
          // Show last_active only when the agent isn't currently working —
          // a "working" pill already implies the agent is live, and a
          // "last active 2s ago" line next to it is just noise.
          const showLastActive =
            m.member_type === "agent" && statusValue && statusValue !== "working" && status?.last_active_at;
          return (
            <div key={m.id} className="group flex items-start gap-3 rounded-lg border p-3">
              <ActorAvatar
                actorType={m.member_type}
                actorId={m.member_id}
                size="lg"
                showStatusDot
                enableHoverCard={m.member_type === "agent"}
                hoverCardVariant="live"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-body font-medium">{getEntityName(m.member_type, m.member_id)}</span>
                  <span className="text-caption text-muted-foreground">
                    {t(($) => $.member_type[m.member_type])}
                  </span>
                  {isLeader(m) && (
                    <span className="inline-flex items-center gap-0.5 text-caption bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-1.5 py-0.5 rounded">
                      <Crown className="size-3" />
                      {t(($) => $.members_tab.leader_chip)}
                    </span>
                  )}
                  {m.member_type === "agent" && statusLabel && (
                    <span className="inline-flex items-center gap-1 text-caption text-muted-foreground">
                      <span className={`h-1.5 w-1.5 rounded-full ${dotClass ?? "bg-muted-foreground/40"}`} />
                      {statusLabel}
                    </span>
                  )}
                </div>
                {canManage ? (
                  <RoleEditor
                    value={m.role ?? ""}
                    onSave={async (next) => { await onUpdateRole(m, next); }}
                  />
                ) : m.role ? (
                  <div className="mt-0.5 text-caption text-muted-foreground">{m.role}</div>
                ) : null}
                {primaryIssue && (
                  <div className="mt-1 flex items-center gap-1 text-caption text-muted-foreground min-w-0">
                    <AppLink
                      href={p.issueDetail(primaryIssue.issue_id)}
                      className="inline-flex items-center gap-1 min-w-0 hover:text-foreground transition-colors"
                    >
                      <span className="font-mono text-micro uppercase shrink-0">{primaryIssue.identifier}</span>
                      <span className="truncate">{primaryIssue.title}</span>
                      {primaryIssue.issue_status === "blocked" && (
                        <span className="shrink-0 inline-flex items-center text-micro uppercase tracking-wide text-warning">
                          {t(($) => $.members_tab.issue_status_blocked)}
                        </span>
                      )}
                    </AppLink>
                    {extraIssueCount > 0 && (
                      <span className="shrink-0">
                        · {t(($) => $.members_tab.active_issue_more, { count: extraIssueCount })}
                      </span>
                    )}
                  </div>
                )}
                {showLastActive && (
                  <div className="mt-0.5 text-caption text-muted-foreground">
                    {t(($) => $.members_tab.last_active_label, {
                      time: timeAgo(status!.last_active_at!),
                    })}
                  </div>
                )}
              </div>
            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
              {m.member_type === "agent" && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <AppLink
                        href={p.agentDetail(m.member_id)}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                        aria-label={t(($) => $.members_tab.view_agent_tooltip)}
                      >
                        <ArrowUpRight className="size-3.5" />
                      </AppLink>
                    }
                  />
                  <TooltipContent>
                    {t(($) => $.members_tab.view_agent_tooltip)}
                  </TooltipContent>
                </Tooltip>
              )}
              {canManage && m.member_type === "agent" && !isLeader(m) && !isArchived(m) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-amber-600 h-8 w-8 p-0"
                        onClick={() => onSetLeader(m.member_id)}
                        disabled={setLeaderPending}
                        aria-label={t(($) => $.members_tab.make_leader_tooltip)}
                      >
                        <Crown className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipContent>
                    {t(($) => $.members_tab.make_leader_tooltip)}
                  </TooltipContent>
                </Tooltip>
              )}
              {canManage && !isLeader(m) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-destructive h-8 w-8 p-0"
                        onClick={() => onRemoveMember(m)}
                        aria-label={t(($) => $.members_tab.remove_member_tooltip)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipContent>
                    {t(($) => $.members_tab.remove_member_tooltip)}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
}

// Instructions tab body — mirrors agent's InstructionsTab. ContentEditor +
// Save button. The squad leader's prompt picks these up at task claim time
// (server/internal/handler/daemon.go).
function SquadInstructionsTab({
  squad,
  canManage,
  onSave,
  onDirtyChange,
}: {
  squad: Squad;
  canManage: boolean;
  onSave: (instructions: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useT("squads");
  const [value, setValue] = useState(squad.instructions ?? "");
  const [baseline, setBaseline] = useState(squad.instructions ?? "");
  const [remoteChanged, setRemoteChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const editorRef = useRef<ContentEditorRef>(null);
  const persistedRef = useRef({ id: squad.id, instructions: squad.instructions ?? "" });
  const localRef = useRef(value);
  localRef.current = value;
  const isDirty = value !== baseline;

  useEffect(() => {
    const previous = persistedRef.current;
    const switchingSquads = previous.id !== squad.id;
    if (!switchingSquads && saving) return;
    const next = squad.instructions ?? "";
    const changed = previous.instructions !== next;
    const wasDirty = localRef.current !== previous.instructions;
    persistedRef.current = { id: squad.id, instructions: next };
    setBaseline(next);
    if (switchingSquads || (!wasDirty && changed)) {
      setValue(next);
      setRemoteChanged(false);
    } else if (changed) {
      setRemoteChanged(wasDirty && localRef.current !== next);
    }
  }, [squad.id, squad.instructions, saving]);

  useEffect(() => {
    // A read-only viewer never has unsaved changes to guard on tab-switch.
    onDirtyChange?.(canManage && isDirty);
  }, [canManage, isDirty, onDirtyChange]);

  const handleSave = async () => {
    if (savingRef.current || !canManage) return;
    const submitted = editorRef.current?.getMarkdown() ?? localRef.current;
    savingRef.current = true;
    setValue(submitted);
    setSaving(true);
    try {
      await onSave(submitted);
      persistedRef.current = { id: squad.id, instructions: submitted };
      setBaseline(submitted);
      setRemoteChanged(false);
    } catch {
      // toast handled by parent
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4">
      <p className="text-caption text-muted-foreground">
        {t(($) => $.instructions_tab.description)}
      </p>

      {canManage && remoteChanged && isDirty && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.instructions_tab.remote_changed)}</p>}
      <div
        className={`flex-1 min-h-0 overflow-y-auto rounded-md border bg-background px-4 py-3 transition-colors ${
          canManage ? "focus-within:border-input" : ""
        }`}
      >
        {canManage ? <ContentEditor
          key={squad.id}
          ref={editorRef}
          value={value}
          onUpdate={setValue}
          aria-label={t(($) => $.detail_tabs.instructions)}
          placeholder={t(($) => $.instructions_tab.placeholder)}
          debounceMs={150}
          disableMentions
          className="min-h-full"
        /> : <ReadonlyContent content={squad.instructions ?? ""} className="min-h-full" />}
      </div>

      {canManage && (
        <div className="flex items-center justify-end gap-3">
          {isDirty && (
            <span className="text-caption text-muted-foreground">{t(($) => $.instructions_tab.unsaved_changes)}</span>
          )}
          <Button size="sm" onClick={handleSave} disabled={!isDirty || saving}>
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {t(($) => $.instructions_tab.save_button)}
          </Button>
        </div>
      )}
    </div>
  );
}
