import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode, type CSSProperties, type Ref } from "react";
import { Box, CalendarDays, ChevronDown, ChevronRight, Layers3, Maximize2, Minimize2, MonitorCheck, Send, ShieldCheck, SlidersHorizontal, Waypoints, XIcon } from "lucide-react";
import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { collaborationCreationOptions, collaborationDeliveryKey, collaborationDeliveryRevision, collaborationKeys,
  CollaborationCreationRejectedError,
  CollaborationCreationFieldsSchema, collaborationPropertyValueMatchesDefinition,
  executeCollaborationCreation, isCollaborationDenied, isCollaborationScopeCurrent, prepareCollaborationCreation, readCollaborationDeliveryRecords,
  subscribeCollaborationDelivery, useCollaborationDeliveryForm, type CollaborationCreationDraft, type CollaborationCreationOptions,
  type CollaborationCreationFields, type CollaborationIssue, type CollaborationScope } from "@multica/core/collaboration";
import type { IssuePropertyValue } from "@multica/core/types";
import { accountPath } from "@multica/core/paths";
import { isImeComposing } from "@multica/core/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { PageLoading } from "../common/page-loading";
import { matchesPinyin } from "../editor/extensions/pinyin-match";
import { PickerItem, PickerSection, PropertyPicker } from "../issues/components/pickers/property-picker";
import { CollaborationQueryState } from "./query-state";
import { CollaborationAccountPicker } from "./account-picker";
import { CollaborationAttachmentPicker } from "./attachment-picker";
import { CollaborationIterationInput, CollaborationLabelInput, CollaborationPropertyInputs, CollaborationParentInputs, CollaborationProjectSelect, type CollaborationSourceSelection, collaborationSelectClass } from "./field-inputs";
import { useCollaborationLabels } from "./labels";
import { collaborationFocusWithinClass, collaborationPickerContentClass } from "./form-styles";
import { PriorityIcon } from "../issues/components/priority-icon";
import { StatusIcon } from "../issues/components/status-icon";
import { CollaborationCreationSignal } from "./creation-signal";
import styles from "./creation-form.module.css";
import { recoverFocus } from "./focus";
import { CollaborationCreationDescriptionAssist } from "./creation-description-assist";

export interface CollaborationInitialIteration { sourceWorkspaceId: string; id: string; name: string; revision: string }

export function CollaborationCreationEntry({ scope, sourceWorkspaceId, initialIteration, renderTrigger, open: controlledOpen, onOpenChange, onDismiss, hideTrigger = false, returnFocus }: {
  scope: CollaborationScope; sourceWorkspaceId?: string; initialIteration?: CollaborationInitialIteration; renderTrigger?: (label: string) => ReactElement;
  open?: boolean; onOpenChange?: (open: boolean) => void; hideTrigger?: boolean;
  /** Explicit dismissal only; successful creation closes and navigates separately. */
  onDismiss?: () => void;
  returnFocus?: { current: HTMLElement | null };
}) {
  const { t } = useT("collaboration");
  const navigation = useNavigation();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const dismiss = () => { setOpen(false); onDismiss?.(); };
  const [size, setSize] = useState<"default" | "assist" | "expanded">("default");
  const explicitlySized = useRef(false);
  useEffect(() => {
    if (controlledOpen === true) { setSize("default"); explicitlySized.current = false; }
  }, [controlledOpen]);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const expanded = size === "expanded";
  const resizeLabel = expanded ? t(($) => $.creation.collapse) : t(($) => $.creation.expand);
  const headerActions = <div className="flex shrink-0 items-center gap-1">
    <Button type="button" variant="ghost" size="icon-sm" className="max-sm:size-11 pointer-coarse:size-11"
      aria-label={resizeLabel} title={resizeLabel} aria-pressed={expanded}
      onClick={() => { explicitlySized.current = true; setSize(expanded ? "default" : "expanded"); }}>
      {expanded ? <Minimize2 aria-hidden className="size-4" /> : <Maximize2 aria-hidden className="size-4" />}
    </Button>
    <DialogClose render={<Button variant="ghost" size="icon-sm" className="max-sm:size-11 pointer-coarse:size-11" />}
      aria-label={t(($) => $.creation.close)} title={t(($) => $.creation.close)}><XIcon aria-hidden className="size-4" /></DialogClose>
  </div>;
  return <Dialog open={open} onOpenChange={(next) => {
    if (next) { setSize("default"); explicitlySized.current = false; }
    if (next) setOpen(true);
    else dismiss();
  }}>
    {!hideTrigger && <DialogTrigger ref={trigger} render={renderTrigger?.(t(($) => $.creation.entry)) ??
      <Button className="pointer-coarse:min-h-11 focus-visible:ring-faint-foreground focus-visible:border-faint-foreground">{t(($) => $.creation.entry)}</Button>} />}
    <DialogContent ref={dialog} showCloseButton={false} showMaximizeButton={false} data-expanded={expanded}
      maximized={expanded} onMaximizedChange={(next) => { explicitlySized.current = true; setSize(next ? "expanded" : "default"); }}
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      finalFocus={returnFocus ? () => returnFocus.current : undefined}
      initialFocus={() => {
        if (document.activeElement === trigger.current) dialog.current?.focus({ preventScroll: true });
        // Base UI otherwise queues an unconditional focus frame. Recover only
        // while focus is still lost, so an intervening user interaction wins.
        recoverFocus(() => {
          const popup = dialog.current;
          if (!popup?.hasAttribute("data-open")) return null;
          return popup.querySelector<HTMLElement>('[data-creation-title]:not(:disabled)')
            ?? popup.querySelector<HTMLElement>('[data-creation-source-empty]:not(:disabled)') ?? popup;
        });
        return false;
      }}
      className={`${styles.dialog} flex w-[calc(100vw-1.5rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden rounded-2xl bg-surface-raised p-0 motion-reduce:animate-none ${size === "assist" ? "h-[min(48rem,92dvh)]" : "h-[min(41rem,92dvh)]"} max-h-[92dvh] sm:max-w-[62.5rem] ${collaborationFocusWithinClass}`} closeLabel={t(($) => $.creation.close)}>
      <header className="flex shrink-0 items-center gap-2.5 border-b px-4 py-2 sm:px-8 sm:py-4">
        <Waypoints aria-hidden className={styles.symbol} />
        <DialogTitle className="min-w-0 flex-1 text-title-sm font-semibold tracking-normal sm:text-title">{t(($) => $.creation.title)}</DialogTitle>
        {headerActions}
      </header>
      <DialogDescription className="sr-only">{t(($) => $.creation.help)}</DialogDescription>
      {open && <CollaborationCreationPanel scope={scope} sourceWorkspaceId={sourceWorkspaceId} initialIteration={initialIteration} constrained
        onNeedsSpace={() => { if (!explicitlySized.current) setSize((current) => current === "default" ? "assist" : current); }} onCancel={dismiss} onCreated={(issue) => {
        setOpen(false); navigation.push(accountPath({ view: "participating", issueId: issue.id }));
      }} />}
    </DialogContent>
  </Dialog>;
}

export function CollaborationCreationPanel({ scope, sourceWorkspaceId, initialIteration, onCreated, constrained = false, onCancel, onNeedsSpace }: {
  scope: CollaborationScope; sourceWorkspaceId?: string; initialIteration?: CollaborationInitialIteration; onCreated: (issue: CollaborationIssue) => void; constrained?: boolean; onCancel?: () => void; onNeedsSpace?: () => void;
}) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  useSyncExternalStore(subscribeCollaborationDelivery, collaborationDeliveryRevision, () => 0);
  let draftError = false;
  let records: ReturnType<typeof readCollaborationDeliveryRecords> = [];
  try { records = readCollaborationDeliveryRecords(scope); } catch { draftError = true; }
  const previousSource = records.find((record) => record.scope.context.kind === "creation")?.scope.context.sourceWorkspaceId;
  const pendingSource = records.find((record) => record.scope.context.kind === "creation" && (record.kind === "upload" || record.kind === "creation" && record.input !== null))?.scope.context.sourceWorkspaceId;
  const [selection, setSelection] = useState(pendingSource ?? sourceWorkspaceId ?? previousSource ?? "");
  const sources = useQuery(collaborationCreationOptions(client, scope));
  const sourceId = selection || (sources.data?.sources.length === 1 ? sources.data.sources[0]!.id : "");
  useEffect(() => {
    if (constrained && !sourceId) recoverFocus(() => sourceTrigger.current);
  }, [constrained, sourceId, sources.data]);
  const creationKey = [...collaborationKeys.scope(scope), "creation"];
  // Core retires records before onSuccess. Keep the owning form mounted through
  // that interval, as well as while a contentful request awaits confirmation.
  const processing = useIsMutating({ mutationKey: creationKey, predicate: (mutation) => {
    const key = mutation.options.mutationKey;
    return key?.length === creationKey.length + 2 && (key[key.length - 1] === "create" || key[key.length - 1] === "recover");
  } }) > 0;
  const sourceLocked = processing || Boolean(pendingSource);
  const recoveries = records.filter((record): record is CollaborationCreationDraft => record.kind === "creation" && record.input === null);
  const recovery = useMutation({ mutationKey: [...collaborationDeliveryKey(scope, { kind: "creation", sourceWorkspaceId: sourceId }), "recover"], retry: false,
    mutationFn: (draft: CollaborationCreationDraft) => executeCollaborationCreation(client, scope, draft, true),
    onSuccess: (issue) => { if (isCollaborationScopeCurrent(scope)) onCreated(issue); } });
  const notices = <>
    {sources.isPending && <PageLoading label={t(($) => $.page.loading)}><p role="status">{t(($) => $.page.loading)}</p></PageLoading>}
    {sources.error && <CollaborationQueryState error={sources.error} retry={() => void sources.refetch()} />}
    {draftError && <p role="alert">{t(($) => $.workflow.storageError)}</p>}
    {recoveries.map((draft) => <div key={draft.requestId} className="space-y-2"><p className="text-caption text-muted-foreground">{t(($) => $.creation.recoveryOnly)}</p>
      <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={recovery.isPending} onClick={() => recovery.mutate(draft)}>{t(($) => $.creation.recover)}</Button></div>)}
    {recovery.error && <CollaborationQueryState error={recovery.error} />}
    {sources.data && <>
      {!sources.data.creation_enabled && <p role="status" className="text-body text-muted-foreground">{sources.data.human_delivery_version !== 1 ? t(($) => $.page.upgradeRequired) : t(($) => $.creation.disabled)}</p>}
      {sources.data.sources.length === 0 && <p className="text-body text-muted-foreground">{t(($) => $.creation.noSources)}</p>}
    </>}
  </>;
  const currentSource = sources.data?.sources.find((source) => source.id === sourceId);
  const availableSource = !draftError && currentSource;
  return <div className={`${styles.panel} ${collaborationFocusWithinClass}`}>
    {sources.data && <div className={styles.route}>
      <CreationSourcePicker
        sources={sources.data.sources}
        sourceId={sourceId}
        currentSource={currentSource}
        disabled={sourceLocked}
        triggerRef={sourceTrigger}
        onSelect={(nextId) => { if (!sourceLocked) setSelection(nextId); }}
      />
      {availableSource && <CollaborationCreationSignal />}
    </div>}
    {availableSource ? <SelectedCreationSource key={`${scope.apiScope}:${scope.userId}:${sourceId}`} scope={scope} sourceId={sourceId} initialIteration={initialIteration} onCreated={onCreated}
      constrained={constrained} onCancel={onCancel} onNeedsSpace={onNeedsSpace} notices={notices} />
      : <CreationContents constrained={constrained} actions={onCancel && <CancelCreation onCancel={onCancel} />}>
          {notices}
          {!draftError && sources.data?.creation_enabled && sources.data.sources.length > 0 &&
            <p className="text-body text-muted-foreground">{t(($) => $.creation.help)}</p>}
        </CreationContents>}
  </div>;
}

function CreationSourcePicker({
  sources,
  sourceId,
  currentSource,
  disabled,
  triggerRef,
  onSelect,
}: {
  sources: CollaborationCreationOptions["sources"];
  sourceId: string;
  currentSource: CollaborationCreationOptions["sources"][number] | undefined;
  disabled: boolean;
  triggerRef: Ref<HTMLButtonElement>;
  onSelect: (workspaceId: string) => void;
}) {
  const { t } = useT("collaboration");
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const isOpen = open && !disabled;
  const search = query.trim().toLowerCase();
  const filtered = sources.filter((source) => !search ||
    source.name.toLowerCase().includes(search) ||
    source.slug.toLowerCase().includes(search) ||
    matchesPinyin(source.name, search));

  return <PropertyPicker
    open={isOpen}
    onOpenChange={(next) => { if (!disabled) setOpen(next); }}
    align="start"
    width="w-80 max-w-[calc(100vw-24px)]"
    searchable
    searchPlaceholder={t(($) => $.creation.sourceSearch)}
    onSearchChange={setQuery}
    listboxId={listboxId}
    listboxLabel={t(($) => $.creation.source)}
    navigationResetKey={JSON.stringify([sourceId, filtered.map((source) => source.id)])}
    triggerAriaLabel={t(($) => $.creation.source)}
    triggerAriaDescription={currentSource ? `${currentSource.name} ${currentSource.slug}` : t(($) => $.creation.chooseSource)}
    triggerRender={
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-creation-source-empty={!sourceId ? "" : undefined}
        data-source-workspace-id={sourceId || undefined}
        title={currentSource ? `${currentSource.name} (${currentSource.slug})` : t(($) => $.creation.chooseSource)}
        className={cn(
          styles.source,
          "cursor-pointer text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-65",
          isOpen && "bg-surface-raised/90 ring-1 ring-brand/30",
        )}
      />
    }
    trigger={
      <>
        <span className={styles.workspace}><Layers3 aria-hidden className="size-4 sm:size-6" /></span>
        <span className="min-w-0">
          <span className="block truncate text-caption text-muted-foreground">{t(($) => $.creation.source)}</span>
          <span className="flex items-center gap-1 text-body font-semibold sm:gap-2 sm:text-title-sm">
            <span className="truncate">{currentSource?.name ?? t(($) => $.creation.chooseSource)}</span>
            <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", isOpen && "rotate-180 text-brand")} />
          </span>
        </span>
      </>
    }
    contentClassName={`${collaborationPickerContentClass} overflow-hidden rounded-xl max-h-(--available-height) [&>div]:min-h-0 [&>div[role=listbox]]:shrink [&>div[role=listbox]]:overscroll-contain [&>div:not([role=listbox])]:shrink-0`}
    footer={
      <p className="px-2 py-1.5 text-caption text-muted-foreground">
        {t(($) => $.creation.sourceFooterHint)}
      </p>
    }
  >
    {filtered.length === 0 ? (
      <p role="status" className="px-2 py-4 text-center text-caption text-muted-foreground">
        {t(($) => $.creation.sourceNoMatches)}
      </p>
    ) : (
      <PickerSection label={`${t(($) => $.creation.sourceSection)} (${filtered.length})`}>
        {filtered.map((source) => {
          const isSelected = source.id === sourceId;
          const badgeChar = Array.from(source.name.trim())[0]?.toUpperCase() ?? "?";
          return (
            <PickerItem
              key={source.id}
              optionId={`${listboxId}-${source.id}`}
              ariaLabel={`${source.name}, ${source.slug}`}
              selected={isSelected}
              disabled={disabled}
              checkClassName="text-brand"
              className={cn(
                "min-h-11 rounded-lg px-2.5 py-2",
                isSelected && "bg-brand/8 font-medium text-foreground hover:bg-brand/12",
              )}
              onClick={() => {
                if (disabled) return;
                onSelect(source.id);
                setOpen(false);
              }}
            >
              <span
                aria-hidden
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-md border text-caption font-semibold",
                  isSelected
                    ? "border-brand/30 bg-brand/10 text-brand"
                    : "border-surface-border bg-surface-hover text-foreground",
                )}
              >
                {badgeChar}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate">{source.name}</span>
                  {isSelected && (
                    <span className="shrink-0 rounded-full border border-brand/30 bg-brand/8 px-1.5 py-0.5 text-micro font-medium text-brand">
                      {t(($) => $.creation.sourceCurrent)}
                    </span>
                  )}
                </span>
                <span className="block truncate font-mono text-caption font-normal text-muted-foreground">
                  {source.slug}
                </span>
              </span>
            </PickerItem>
          );
        })}
      </PickerSection>
    )}
  </PropertyPicker>;
}

function CreationContents({ constrained, children, properties, actions, advanced }: { constrained: boolean; children: ReactNode; properties?: ReactNode; actions?: ReactNode; advanced?: ReactNode }) {
  return <>
    <div data-collaboration-creation-body className={`${styles.body} ${constrained ? "overflow-y-auto overscroll-contain scroll-py-1 [&_:is(input,textarea,select,button,summary)]:scroll-my-1" : ""}`}
      onFocusCapture={constrained ? (event) => {
        const body = event.currentTarget;
        const target = event.target;
        // React focus also bubbles from portals; only reveal actual body controls.
        if (!(target instanceof HTMLElement) || !body.contains(target) || !target.matches("input,textarea,select,button,summary")) return;
        const visible = body.getBoundingClientRect();
        const focused = target.getBoundingClientRect();
        if (body.clientHeight <= 0 || visible.height <= 0 || focused.height <= 0) return;
        if (focused.top < visible.top + 4 || focused.bottom > visible.bottom - 4) target.scrollIntoView({ block: "nearest" });
      } : undefined}>
      <div className={styles.columns}>
        <div className={styles.editor}>{children}</div>
        {properties && <aside data-collaboration-creation-properties className={styles.properties}>{properties}</aside>}
      </div>
      {advanced}
    </div>
    {actions && <footer data-collaboration-creation-actions className={styles.footer}>{actions}</footer>}
  </>;
}

function CreationProperty({ id, label, icon, date, children }: {
  id: string; label: string; icon: ReactNode; date?: boolean; children: ReactNode;
}) {
  return <div className={styles.row}>
    <label htmlFor={id}>{label}</label>
    <span aria-hidden>{icon}</span>
    {children}
    {!date && <ChevronDown aria-hidden className="pointer-events-none size-3.5 text-muted-foreground" />}
  </div>;
}

function CancelCreation({ onCancel }: { onCancel: () => void }) {
  const { t } = useT("collaboration");
  return <Button type="button" variant="outline" className="min-h-10 px-5 pointer-coarse:min-h-11" onClick={onCancel}>{t(($) => $.creation.cancel)}</Button>;
}

function SelectedCreationSource({ scope, sourceId, initialIteration, onCreated, constrained, onCancel, notices, onNeedsSpace }: {
  scope: CollaborationScope; sourceId: string; initialIteration?: CollaborationInitialIteration; onCreated: (issue: CollaborationIssue) => void; constrained: boolean; onCancel?: () => void; notices: ReactNode; onNeedsSpace?: () => void;
}) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const draft = useCollaborationDeliveryForm({ server: scope.server, userId: scope.userId,
    context: { kind: "creation", sourceWorkspaceId: sourceId } }, "creation");
  const projectId = draft.form.initialFields?.project_id ?? undefined;
  const [parentSearch, setParentSearch] = useState("");
  const [parentQuery, setParentQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setParentQuery(parentSearch.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [parentSearch]);
  const queryOptions = collaborationCreationOptions(client, scope, sourceId, parentQuery, projectId);
  const query = useQuery({ ...queryOptions, placeholderData: keepPreviousData });
  // Reuse authorized Query data after a transient search failure, never after
  // source access loss, so retry keeps this form mounted with its input intact.
  const retained = client.getQueriesData<CollaborationCreationOptions>({ queryKey: [...collaborationDeliveryKey(scope, { kind: "creation", sourceWorkspaceId: sourceId }), "options"] })
    .sort(([left], [right]) => (client.getQueryState(right)?.dataUpdatedAt ?? 0) - (client.getQueryState(left)?.dataUpdatedAt ?? 0))
    .find(([, value]) => value?.source?.id === sourceId)?.[1];
  const loaded = isCollaborationDenied(query.error) ? undefined : query.data ?? retained;
  const options = loaded?.stage_policy_observation?.state === "known" && loaded.stage_policy_observation.project_id !== projectId
    ? { ...loaded, stage_policy_observation: undefined } : loaded;
  const fields = loaded?.fields;
  const prefillChecked = useRef<string | null>(null);
  useEffect(() => {
    if (!initialIteration || initialIteration.sourceWorkspaceId !== sourceId || !fields || prefillChecked.current === draft.form.draftId) return;
    prefillChecked.current = draft.form.draftId;
    // Only an untouched new draft accepts entry defaults; stored intent wins.
    let saved: ReturnType<typeof readCollaborationDeliveryRecords>;
    try { saved = readCollaborationDeliveryRecords({ ...scope, context: { kind: "creation", sourceWorkspaceId: sourceId } }); } catch { return; }
    const period = fields.source_options.iterations.find(item => item.id === initialIteration.id);
    if (saved.length || draft.form.title || draft.form.content || draft.form.initialFields || draft.error || !period || period.revision !== initialIteration.revision) return;
    draft.update({ initialFields: { current_iteration_id: initialIteration.id, expected_iteration_revision: initialIteration.revision } });
  }, [initialIteration, sourceId, fields, draft, scope]);
  if (!options?.source) return <>
    <CreationContents constrained={constrained} actions={onCancel && <CancelCreation onCancel={onCancel} />}>{notices}
      {query.isPending && !options ? <PageLoading label={t(($) => $.page.loading)}><p role="status">{t(($) => $.page.loading)}</p></PageLoading> : <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />}
    </CreationContents>
  </>;
  return <CreationForm scope={scope} options={options} draft={draft} initialIteration={initialIteration?.sourceWorkspaceId === sourceId ? initialIteration : undefined} onCreated={onCreated} parentSearch={parentSearch} onParentSearch={setParentSearch}
    optionsPending={parentSearch.trim() !== parentQuery || query.isFetching || query.isPlaceholderData} optionsError={query.error} onRetryOptions={() => void query.refetch()}
    sourceAccessCurrent={() => !isCollaborationDenied(client.getQueryState(queryOptions.queryKey)?.error)}
    constrained={constrained} onCancel={onCancel} notices={notices} onNeedsSpace={onNeedsSpace} />;
}

function CreationForm({ scope, options, draft, initialIteration, onCreated, parentSearch, onParentSearch, optionsPending, optionsError, onRetryOptions, sourceAccessCurrent, constrained, onCancel, notices, onNeedsSpace }: {
  scope: CollaborationScope; options: CollaborationCreationOptions; onCreated: (issue: CollaborationIssue) => void;
  draft: ReturnType<typeof useCollaborationDeliveryForm>; initialIteration?: CollaborationInitialIteration;
  parentSearch: string; onParentSearch: (search: string) => void; optionsPending: boolean; optionsError: unknown; onRetryOptions: () => void; sourceAccessCurrent: () => boolean;
  constrained: boolean; onCancel?: () => void; notices: ReactNode; onNeedsSpace?: () => void;
}) {
  const { t } = useT("collaboration");
  const labels = useCollaborationLabels();
  const client = useQueryClient();
  const id = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (constrained) recoverFocus(() => titleInput.current); }, [constrained]);
  const sourceId = options.source!.id;
  const context = { kind: "creation" as const, sourceWorkspaceId: sourceId };
  const { form } = draft;
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const [uploading, setUploading] = useState(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const create = useMutation({ mutationKey: [...collaborationDeliveryKey(scope, context), "create"], retry: false, networkMode: "always",
    mutationFn: ({ value, recovery }: { value: CollaborationCreationDraft; recovery: boolean }) => executeCollaborationCreation(client, scope, value, recovery),
    onSuccess: (issue) => { if (active.current && isCollaborationScopeCurrent(scope)) onCreated(issue); } });
  const feedback = useRef<HTMLDivElement>(null);
  // Reveal a settled mutation outcome, without query refreshes or edits taking
  // over the user's scroll position or changing keyboard focus.
  useEffect(() => {
    if (!constrained || !create.isError || !active.current) return;
    const currentScope = { server: scope.server, apiScope: scope.apiScope, userId: scope.userId };
    if (isCollaborationScopeCurrent(currentScope)) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [constrained, create.isError, create.error, scope.server, scope.apiScope, scope.userId]);
  const locked = create.isPending || draft.creations.length > 0 || Boolean(draft.error) || uploading || draft.uploads.length > 0;
  const editable = !locked && options.creation_enabled;
  const assistCurrent = () => {
    if (!active.current || !isCollaborationScopeCurrent(scope)) return false;
    if (isCollaborationDenied(optionsError) || !sourceAccessCurrent()) return false;
    try {
      const forms = readCollaborationDeliveryRecords(form.scope).filter((record) => record.kind === "form" && record.purpose === "creation");
      // A new empty draft is not persisted until its first edit. Nonempty
      // requests must still own a stored record, so retirement fences late AI.
      return forms.some((record) => record.draftId === form.draftId) || forms.length === 0 && !form.content && !form.title;
    } catch { return false; }
  };
  const assistBlocked = () => {
    if (!editable || !assistCurrent()) return true;
    try { return readCollaborationDeliveryRecords(form.scope).some((record) => record.draftId === form.draftId && (record.kind === "upload" || record.kind === "creation")); }
    catch { return true; }
  };
  const pendingRequest = draft.creations.find((value) => value.requestId === create.variables?.value.requestId);
  const initial = form.initialFields ?? {};
  const fields = options.fields;
  const updateFields = (value: Partial<CollaborationCreationFields>) => draft.update({ initialFields: { ...initial, ...value } });
  const status = initial.status ?? fields?.default_status ?? "todo";
  const sourceInputs = {
    value: { projectId: initial.project_id ?? null, parentIssueId: initial.parent_issue_id ?? null, stage: initial.stage ?? null },
    onChange: (value: CollaborationSourceSelection) => updateFields({ project_id: value.projectId, parent_issue_id: value.parentIssueId, stage: value.stage }),
  };
  const updateProperty = (propertyId: string, value: IssuePropertyValue | undefined) => {
    const next = { ...initial.properties };
    if (value === undefined) delete next[propertyId]; else next[propertyId] = value;
    updateFields({ properties: next });
  };
  const properties: Record<string, IssuePropertyValue> = {};
  for (const [key, value] of Object.entries(initial.properties ?? {})) if (value !== null) properties[key] = value;
  const initialResult = CollaborationCreationFieldsSchema.safeParse(initial);
  const stageError = !initialResult.success && initialResult.error.issues.some((issue) => issue.path[0] === "stage")
    ? labels.creationRejection("invalid_stage") : undefined;
  const catalogCurrent = !optionsPending && !optionsError;
  const catalogValid = !catalogCurrent || (fields === undefined ? Object.keys(initial).length === 0 :
    (!initial.status || fields.statuses.some((item) => item.key === initial.status)) &&
    (initial.label_ids ?? []).every((id) => fields.labels.some((item) => item.id === id)) &&
    Object.entries(properties).every(([id, value]) => fields.properties.some((definition) => definition.id === id && collaborationPropertyValueMatchesDefinition(value, definition))) &&
    (!initial.current_iteration_id || fields.source_options.iterations_enabled && fields.source_options.iterations.some((item) => item.id === initial.current_iteration_id)));
  const initialValid = initialResult.success && catalogValid;
  const invalidSelection = !catalogValid || (!initialResult.success && initialResult.error.issues.some((issue) => issue.path[0] !== "stage"));
  const iterationChanged = initial.current_iteration_id && fields?.source_options.iterations.some((item) => item.id === initial.current_iteration_id && item.revision !== initial.expected_iteration_revision);
  const initialSection = useRef<HTMLElement>(null);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  useEffect(() => { if (!initialValid) setFieldsOpen(true); }, [initialValid, fields]);
  useEffect(() => { if (fieldsOpen) initialSection.current?.scrollIntoView?.({ block: "nearest" }); }, [fieldsOpen]);
  const configuredCount = [
    initial.status && initial.status !== fields?.default_status,
    initial.priority && initial.priority !== "none",
    initial.start_date, initial.due_date, initial.label_ids?.length,
    initial.project_id, initial.parent_issue_id, initial.stage, initial.current_iteration_id,
  ].filter(Boolean).length + Object.keys(properties).length;
  const submitHint = draft.uploads.length > 0 && !uploading ? t(($) => $.creation.uploadRecoveryHint)
    : editable && initialValid && !form.title.trim() ? t(($) => $.creation.titleRequired) : null;
  const canSubmit = editable && catalogCurrent && form.title.trim() !== "" && initialValid;
  const quickProperties = fields && <>
    <h3 className="text-body-lg font-semibold max-md:sr-only">{t(($) => $.creation.properties)}</h3>
    <fieldset disabled={!editable} className={styles.rows}>
      <CreationProperty id={`${id}-status`} label={t(($) => $.detail.status)}
        icon={<StatusIcon status={status} category={fields.statuses.find((item) => item.key === status)?.category} />}>
        <select id={`${id}-status`} value={initial.status ?? fields.default_status} disabled={!catalogCurrent} className={collaborationSelectClass} onChange={(event) => updateFields({ status: event.target.value })}>
          {initial.status && !fields.statuses.some((item) => item.key === initial.status) && <option value={initial.status}>{t(($) => $.fields.unavailableSelection, { value: initial.status })}</option>}
          {fields.statuses.map((status) => <option key={status.key} value={status.key}>{labels.status(status.key) === status.key ? status.name : labels.status(status.key)}</option>)}
        </select>
      </CreationProperty>
      <CreationProperty id={`${id}-priority`} label={t(($) => $.workflow.priority)}
        icon={<PriorityIcon priority={initial.priority ?? "none"} className="size-4" />}>
        <select id={`${id}-priority`} value={initial.priority ?? "none"} className={collaborationSelectClass} onChange={(event) => updateFields({ priority: event.target.value as CollaborationCreationFields["priority"] })}>
          {(["none", "low", "medium", "high", "urgent"] as const).map((value) => <option key={value} value={value}>{t(($) => $.priorities[value])}</option>)}
        </select>
      </CreationProperty>
      <CreationProperty id={`${id}-project`} label={t(($) => $.fields.project)} icon={<Box className={styles.project} />}>
        <CollaborationProjectSelect {...sourceInputs} id={`${id}-project`} options={fields.source_options} />
      </CreationProperty>
      <CreationProperty id={`${id}-due`} label={t(($) => $.workflow.dueDate)} icon={<CalendarDays className="size-4" />} date>
        <Input id={`${id}-due`} type="date" value={initial.due_date ?? ""} onChange={(event) => updateFields({ due_date: event.target.value || null })} className="pointer-coarse:min-h-11" />
      </CreationProperty>
    </fieldset>
    <button type="button" aria-expanded={fieldsOpen} aria-controls={`${id}-initial`} onClick={() => setFieldsOpen((open) => !open)} className={styles.advanced}>
      <SlidersHorizontal aria-hidden className="size-4 shrink-0" /><span>{t(($) => $.fields.initial)}</span>
      {configuredCount > 0 && <span className="text-caption text-muted-foreground">{t(($) => $.fields.configured, { count: configuredCount })}</span>}
      <ChevronRight aria-hidden className="ml-auto size-4 shrink-0" />
    </button>
    <p className="mt-auto flex items-center gap-2 text-caption text-muted-foreground"><ShieldCheck aria-hidden className="size-4 shrink-0" />{t(($) => $.creation.sharing)}</p>
  </>;

  const advanced = fields && <section ref={initialSection} id={`${id}-initial`} aria-label={t(($) => $.fields.initial)} hidden={!fieldsOpen} className="min-w-0 border-t p-5 sm:p-8">
    <fieldset disabled={!editable} className="min-w-0 space-y-5">
      <div className="space-y-2"><label htmlFor={`${id}-start`} className="text-body">{t(($) => $.workflow.startDate)}</label><Input id={`${id}-start`} type="date" value={initial.start_date ?? ""} onChange={(event) => updateFields({ start_date: event.target.value || null })} className="pointer-coarse:min-h-11" /></div>
      <CollaborationLabelInput labels={fields.labels} selectedIds={initial.label_ids ?? []} onChange={(label_ids) => updateFields({ label_ids })} disabled={!editable} />
      <CollaborationPropertyInputs scope={scope} sourceId={sourceId} definitions={fields.properties} values={properties} disabled={!editable}
        onChange={updateProperty} />
      {Object.keys(properties).filter((propertyId) => !fields.properties.some((definition) => definition.id === propertyId)).map((propertyId) => <div key={propertyId} className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="text-caption [overflow-wrap:anywhere]">{t(($) => $.fields.unavailableSelection, { value: propertyId })}</p>
        <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={!editable} onClick={() => updateProperty(propertyId, undefined)}>{t(($) => $.fields.clear)}</Button>
      </div>)}
      <CollaborationParentInputs {...sourceInputs} options={fields.source_options} parentSearch={parentSearch} onParentSearch={onParentSearch}
        parentsPending={optionsPending} parentsError={optionsError} onRetryParents={onRetryOptions} stageError={stageError} disabled={!editable} />
      {initial.parent_issue_id && !initial.project_id && <p className="text-caption text-muted-foreground">{t(($) => $.fields.parentProjectHint)}</p>}
      <CollaborationIterationInput options={fields.source_options} selectedId={initial.current_iteration_id ?? null} disabled={!editable || optionsPending} allowClearWhenDisabled
        onChange={(iterationId) => updateFields({ current_iteration_id: iterationId, expected_iteration_revision: fields.source_options.iterations.find((period) => period.id === iterationId)?.revision })} />
      {iterationChanged && <div className="space-y-2"><p role="status" className="text-caption">{t(($) => $.fields.changed)}</p><Button type="button" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" disabled={!editable || optionsPending}
        onClick={() => updateFields({ expected_iteration_revision: fields.source_options.iterations.find((period) => period.id === initial.current_iteration_id)?.revision })}>{t(($) => $.fields.useCurrentVersion)}</Button></div>}
    </fieldset>
  </section>;

  const actions = <>
    {!draft.error && <p className="flex items-center gap-2 text-caption text-muted-foreground">
      <MonitorCheck aria-hidden className={styles.symbol} />{t(($) => $.creation.saved)}
    </p>}
    <div className="ml-auto flex min-w-0 items-center justify-end gap-2 max-sm:w-full">{onCancel && <CancelCreation onCancel={onCancel} />}
      <Button type="submit" variant="brand" disabled={!canSubmit} aria-describedby={submitHint ? `${id}-submit-hint` : undefined}
        aria-busy={create.isPending || undefined} className={styles.submit}>
        <Send aria-hidden className="size-4" />{t(($) => $.creation.submit)}
      </Button>
    </div>
  </>;

  return <form className="contents"
    onKeyDownCapture={(event) => { if (event.key === "Enter" && isImeComposing(event)) event.preventDefault(); }}
    onSubmit={(event) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault(); if (!canSubmit) return;
    create.mutate({ value: prepareCollaborationCreation(form, crypto.randomUUID()), recovery: false });
  }}>
    <CollaborationAttachmentPicker compact scope={scope} form={form} update={draft.update} uploads={draft.uploads}
      disabled={create.isPending || draft.creations.length > 0 || Boolean(draft.error) || !options.creation_enabled} onBusyChange={setUploading}
      renderComposer={({ trigger, details }) => <>
        <div className={styles.recipient}>
          <CollaborationAccountPicker scope={scope} context={context} selected={form.recipient} allowSelf compact
            selfName={t(($) => $.creation.self)} label={t(($) => $.creation.recipient)} disabled={!editable}
            onSelect={(account) => draft.update({ recipient: account ? { ...account, external: account.external === true } : null, recipientQuery: "" })} />
          <p className="sr-only" role="status">{form.recipient ? t(($) => $.creation.assignedTo, { name: form.recipient.name }) : t(($) => $.creation.assignedSelf)}</p>
        </div>
        <CreationContents constrained={constrained} properties={quickProperties} advanced={advanced} actions={actions}>
          {notices}
          {fields && initialIteration && initial.current_iteration_id !== initialIteration.id && <div className="space-y-2">
            <p className="text-caption text-muted-foreground">{t(($) => $.creation.iterationDraftKept, { name: initialIteration.name })}</p>
            <Button type="button" variant="outline" disabled={!editable || optionsPending || !fields.source_options.iterations.some(item => item.id === initialIteration.id)}
              onClick={() => updateFields({ current_iteration_id: initialIteration.id, expected_iteration_revision: fields.source_options.iterations.find(item => item.id === initialIteration.id)?.revision })}>
              {t(($) => $.creation.applyIteration)}</Button>
          </div>}
          {Boolean(optionsError) && <CollaborationQueryState error={optionsError} retry={onRetryOptions} />}
          <div className="space-y-1">
            {/* The hint sits at the far end so it reads as a status, not as part of the label. */}
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-caption text-muted-foreground">
              <span className="flex items-baseline gap-0.5">
                <label htmlFor={`${id}-title`}>{t(($) => $.creation.titleLabel)}</label>
                <span aria-hidden className="text-destructive">*</span>
              </span>
              {submitHint && <p id={`${id}-submit-hint`}>{submitHint}</p>}
            </div>
            <Input ref={titleInput} data-creation-title id={`${id}-title`} value={form.title} maxLength={1000} disabled={!editable} onChange={(event) => draft.update({ title: event.target.value })} required aria-describedby={submitHint ? `${id}-submit-hint` : undefined} placeholder={t(($) => $.creation.titlePlaceholder)} className="min-h-11 rounded-none border-0 border-b border-transparent bg-transparent px-0 text-title-lg font-semibold shadow-none placeholder:text-body placeholder:font-normal focus-visible:border-ring focus-visible:ring-0 md:text-display-sm dark:bg-transparent" />
          </div>
          <div className="flex grow flex-col gap-1 [&>*]:shrink-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label htmlFor={`${id}-description`} className="block text-caption text-muted-foreground">{t(($) => $.creation.description)}</label>
              <CollaborationCreationDescriptionAssist key={form.draftId} textareaRef={descriptionInput} sourceId={sourceId} value={form.content} title={form.title}
              uploading={uploading || draft.uploads.length > 0} submitting={create.isPending || draft.creations.length > 0}
              isBlocked={assistBlocked} isCurrent={assistCurrent} onChange={(content) => draft.update({ content })} onNeedsSpace={onNeedsSpace} />
            </div>
            <Textarea ref={descriptionInput} id={`${id}-description`} value={form.content} maxLength={1_000_000} disabled={!editable} onChange={(event) => draft.update({ content: event.target.value })} placeholder={t(($) => $.creation.descriptionPlaceholder)} className={`min-h-16 ${constrained ? "grow basis-auto" : ""} w-full resize-none rounded-md border-0 bg-transparent px-0 text-body shadow-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring dark:bg-transparent`} />
          </div>
          <div className={styles.attachments}>{details}{trigger}</div>
          {invalidSelection && <div className="space-y-2"><p role="alert" className="text-body">{t(($) => $.fields.invalidSelection)}</p>
            {!fields && <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={!editable} onClick={() => draft.update({ initialFields: {} })}>{t(($) => $.fields.clearInitial)}</Button>}</div>}
          {Boolean(draft.error) && <p role="alert">{t(($) => $.workflow.storageError)}</p>}
          {(create.isPending || Boolean(create.error) || draft.creations.length > 0) && <div className="space-y-5">
          {create.error instanceof CollaborationCreationRejectedError && <div ref={feedback} role="status" className="space-y-2 text-body text-muted-foreground">
            <p>{t(($) => $.creation.rejected)}</p><p>{labels.creationRejection(create.error.code)}</p>
          </div>}
          {create.error && !(create.error instanceof CollaborationCreationRejectedError) && <div ref={pendingRequest ? undefined : feedback}>
            <p role="alert" className="text-body text-muted-foreground">{t(($) => $.creation.error)}</p>
          </div>}
          {create.isPending && <p role="status">{t(($) => $.creation.submitting)}</p>}
          {draft.creations.map((value) => <div key={value.requestId} className="space-y-3"><p role="status" className="text-body text-muted-foreground">{t(($) => $.creation.unknown)}</p>
            <div ref={value.requestId === pendingRequest?.requestId ? feedback : undefined} className="flex flex-wrap gap-2"><Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={create.isPending} onClick={() => create.mutate({ value, recovery: true })}>{t(($) => $.creation.recover)}</Button>
              <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={create.isPending || !options.creation_enabled} onClick={() => create.mutate({ value, recovery: false })}>{t(($) => $.creation.retry)}</Button></div>
          </div>)}
          </div>}
        </CreationContents>
      </>} />
  </form>;
}
