import { useEffect, useId, useMemo, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, LoaderCircle, Search, UserRound } from "lucide-react";
import {
  collaborationCreationRecipientOptions,
  collaborationRecipientOptions,
  collaborationRecipientSearchOptions,
  collaborationRecipientSections,
  type CollaborationRecipient,
  type CollaborationRecipientAccount,
  type CollaborationRecipientSearchContext,
  type CollaborationScope,
} from "@multica/core/collaboration";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { useT } from "../i18n";
import { CollaborationQueryState } from "./query-state";
import { PickerItem, PickerSection, PropertyPicker } from "../issues/components/pickers/property-picker";
import { collaborationFocusWithinClass, collaborationPickerContentClass } from "./form-styles";

export interface CollaborationAccountPickerProps {
  scope: CollaborationScope;
  context: CollaborationRecipientSearchContext;
  /** A single account for workflow/creation, or the current accounts for a multi-value field. */
  selected: CollaborationRecipientAccount | readonly CollaborationRecipientAccount[] | null;
  onSelect: (account: CollaborationRecipientAccount | null) => void;
  label: string;
  disabled?: boolean;
  /** Show the creation dialog's recipient endpoint, with the ID in its title. */
  compact?: boolean;
  allowSelf?: boolean;
  selfName?: string;
  membersOnly?: boolean;
  multiple?: boolean;
  maxSelected?: number;
}

function initials(name: string) {
  return Array.from(name.trim())[0] ?? "?";
}

function accountIdentity(account: CollaborationRecipientAccount) {
  return account.user_id.toLowerCase();
}

function selfAccount(scope: CollaborationScope, name: string): CollaborationRecipientAccount {
  return { user_id: scope.userId, name, avatar_url: "", external: false };
}

function toAccount(recipient: CollaborationRecipient): CollaborationRecipientAccount {
  return recipient.recipient;
}

export function CollaborationAccountPicker({
  scope,
  context,
  selected,
  onSelect,
  label,
  disabled = false,
  compact = false,
  allowSelf = false,
  selfName,
  membersOnly = false,
  multiple = false,
  maxSelected,
}: CollaborationAccountPickerProps) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const exactId = useId();
  const listboxId = `${exactId}-accounts`;
  const searchInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [exactOpen, setExactOpen] = useState(false);
  const [exactText, setExactText] = useState("");
  const [exactRequest, setExactRequest] = useState("");
  const selectedAccounts = useMemo(() => {
    if (Array.isArray(selected)) return selected;
    return selected ? [selected] : [];
  }, [selected]);
  const self = allowSelf ? selfAccount(scope, selfName ?? t(($) => $.creation.self)) : null;
  const selectedIds = useMemo(() => new Set(selectedAccounts.map(accountIdentity)), [selectedAccounts]);
  const selfSelected = allowSelf && selected === null;
  const isOpen = open && !disabled;

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [input]);

  const search = useInfiniteQuery({
    ...collaborationRecipientSearchOptions(client, scope, context, query, membersOnly),
    enabled: isOpen && scope.userId !== "",
    placeholderData: keepPreviousData,
  });
  const currentQuery = input.trim();
  const searchPending = currentQuery !== query || search.isPlaceholderData || search.isPending;
  const exactOptions = context.kind === "issue"
    ? collaborationRecipientOptions(client, scope, context.issueId, exactRequest)
    : collaborationCreationRecipientOptions(client, scope, context.sourceWorkspaceId, exactRequest);
  const exact = useQuery({ ...exactOptions, enabled: isOpen && exactOpen && exactRequest !== "" && exactRequest === exactText.trim() });
  const pages = searchPending ? [] : search.data?.pages ?? [];
  const firstPage = pages[0];
  const recent = firstPage?.recent ?? [];
  const matchesQuery = (account: CollaborationRecipientAccount) => !currentQuery ||
    account.name.toLowerCase().includes(currentQuery.toLowerCase()) || accountIdentity(account).includes(currentQuery.toLowerCase());
  const sections = collaborationRecipientSections({ selected: selectedAccounts.filter(matchesQuery), recent: recent.filter(matchesQuery), pages,
    self: self && matchesQuery(self) ? self : null });
  const allAccounts = sections.flatMap((section) => section.accounts);
  const display = selectedAccounts[0] ?? (selfSelected ? self : null);
  const displayName = display?.name ?? t(($) => $.recipientPicker.choose);
  const isRelated = firstPage?.scope === "related";
  const sourceMember = firstPage?.source_member;
  const exactAccount = exact.data ? toAccount(exact.data) : null;
  const exactAllowed = exactAccount !== null && (!membersOnly || exactAccount.external === false);
  // PropertyPicker compares committed row identity for removals/reorders; keep
  // this key stable when pagination only appends accounts.
  const navigationResetKey = currentQuery;
  const canSelectMore = maxSelected === undefined || selectedAccounts.length < maxSelected;

  const pick = (account: CollaborationRecipientAccount) => {
    if (disabled || membersOnly && account.external !== false) return;
    if (allowSelf && accountIdentity(account) === accountIdentity(self!)) {
      onSelect(null);
    } else {
      onSelect(account);
    }
    if (!multiple) setOpen(false);
  };

  const renderAccount = (account: CollaborationRecipientAccount) => {
    const id = accountIdentity(account);
    const isSelf = allowSelf && id === accountIdentity(self!);
    const isSelected = isSelf ? selfSelected : selectedIds.has(id);
    const unavailable = membersOnly && account.external !== false;
    const blocked = disabled || searchPending || unavailable || multiple && !isSelected && !canSelectMore;
    return <div key={id} data-recipient-row>
      <PickerItem selected={isSelected} disabled={blocked} optionId={`${listboxId}-${id}`}
        ariaLabel={`${account.name}, ${t(($) => $.recipientPicker.accountId, { id })}${account.external === true ? `, ${t(($) => $.recipientPicker.external)}` : ""}`}
        className={`pointer-coarse:min-h-11 ${isSelected ? "font-medium text-foreground" : ""}`} onClick={() => { if (!searchPending) pick(account); }}>
        <span aria-hidden><ActorAvatar name={account.name} initials={initials(account.name)} avatarUrl={account.avatar_url} size="sm" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{account.name}</span>
            {account.external === true && <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{t(($) => $.recipientPicker.external)}</span>}
          </span>
          <span className="block text-caption text-muted-foreground [overflow-wrap:anywhere]">{t(($) => $.recipientPicker.accountId, { id })}</span>
        </span>
      </PickerItem>
    </div>;
  };

  const list = currentQuery
    ? <div id={listboxId} role="listbox" aria-label={label} aria-busy={searchPending} aria-multiselectable={multiple || undefined}>{allAccounts.map(renderAccount)}</div>
    : <div id={listboxId} role="listbox" aria-label={label} aria-busy={searchPending} aria-multiselectable={multiple || undefined}>
      {sections.map((section) => section.accounts.length > 0 && <PickerSection key={section.key} label={t(($) => $.recipientPicker.sections[section.key])}>
        {section.accounts.map(renderAccount)}
      </PickerSection>)}
    </div>;

  const exactFooter = currentQuery && <div className="space-y-2">
    {!exactOpen && <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-caption text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => { searchInput.current?.focus(); setExactOpen(true); }}>
      <Search aria-hidden className="size-4 shrink-0" />{t(($) => $.recipientPicker.exactLookup)}
    </button>}
    {exactOpen && <div className="space-y-2 border-t p-2">
      <label className="sr-only" htmlFor={exactId}>{t(($) => $.recipientPicker.exactLookup)}</label>
      <div className="flex gap-2">
        <Input id={exactId} value={exactText} placeholder={t(($) => $.recipientPicker.exactPlaceholder)} className="min-h-11 min-w-0 flex-1" onChange={(event) => { setExactText(event.target.value); setExactRequest(""); }} />
        <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={!exactText.trim() || exact.isFetching} onClick={() => { const value = exactText.trim(); if (exactRequest === value) void exact.refetch(); else setExactRequest(value); }}>{t(($) => $.recipientPicker.findExact)}</Button>
      </div>
      {exact.isError && <CollaborationQueryState error={exact.error} retry={() => void exact.refetch()} />}
      {exact.data && !exactAllowed && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.fields.sourceAccountOnly)}</p>}
      {exactAccount && exactAllowed && <div className="flex items-center gap-2 rounded-md border border-border p-2">
        <ActorAvatar name={exactAccount.name} initials={initials(exactAccount.name)} avatarUrl={exactAccount.avatar_url} size="sm" />
        <span className="min-w-0 flex-1 text-body"><span className="block truncate">{exactAccount.name}</span>
          <span className="block text-caption text-muted-foreground [overflow-wrap:anywhere]">{t(($) => $.recipientPicker.accountId, { id: accountIdentity(exactAccount) })}</span>
        </span>
        {exactAccount.external === true && <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{t(($) => $.recipientPicker.external)}</span>}
        <Button type="button" variant="outline" className="min-h-11 shrink-0" disabled={multiple && !canSelectMore} onClick={() => pick(exactAccount)}>{t(($) => $.creation.useRecipient)}</Button>
      </div>}
    </div>}
  </div>;

  const accountIdText = display && (!multiple || selectedAccounts.length <= 1) ? t(($) => $.recipientPicker.accountId, { id: accountIdentity(display) }) : null;
  const name = multiple && selectedAccounts.length > 1 ? t(($) => $.recipientPicker.selectedCount, { count: selectedAccounts.length }) : displayName;
  const externalBadge = display?.external === true && <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">{t(($) => $.recipientPicker.external)}</span>;
  // Compact controls keep the selected account ID in the native hover title.
  const triggerRender = compact
    ? <button type="button" aria-label={label} disabled={disabled} title={accountIdText ?? undefined} className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg p-1 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:gap-3 sm:p-2" />
    : <button type="button" aria-label={label} disabled={disabled} className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-body hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" />;
  const trigger = compact
    ? <>
      {selfSelected ? <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-foreground sm:size-10"><UserRound aria-hidden className="size-4 sm:size-5" /></span>
        : display && <ActorAvatar name={display.name} initials={initials(display.name)} avatarUrl={display.avatar_url} size="xl"
        className="bg-accent text-accent-foreground ring-1 ring-ring/60 ring-offset-2 ring-offset-background max-sm:size-7! max-sm:text-label!" />}
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-1 text-caption text-muted-foreground">{label}{externalBadge}</span>
        <span className="flex min-w-0 items-center gap-1 text-body font-semibold sm:gap-2 sm:text-title-sm">
          <span className="truncate">{selfSelected ? t(($) => $.recipientPicker.sections.self) : name}</span><ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </span>
      </span>
    </>
    : <span className="flex min-w-0 flex-1 items-center gap-2">
      {display && <ActorAvatar name={display.name} initials={initials(display.name)} avatarUrl={display.avatar_url} size="sm" />}
      <span className="min-w-0 flex-1"><span className="block truncate">{name}</span>
        {accountIdText && <span className="block text-caption text-muted-foreground [overflow-wrap:anywhere]">{accountIdText}</span>}
      </span>
      {externalBadge}
      <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </span>;
  return <div data-recipient-picker className={`min-w-0 ${compact ? "flex" : ""} ${collaborationFocusWithinClass}`}>
    <PropertyPicker open={isOpen} onOpenChange={(next) => { setOpen(next); if (!next) { setExactOpen(false); setExactText(""); setExactRequest(""); } }}
      width="w-96 max-w-[calc(100vw-24px)]" align="start" searchable searchPlaceholder={t(($) => $.recipientPicker.search)}
      navigationResetKey={navigationResetKey} onSearchChange={setInput} listboxId={listboxId} searchInputRef={searchInput}
      contentClassName={`${collaborationPickerContentClass} max-h-(--available-height) overflow-y-auto [&>div]:min-h-0 [&>div:has(>[role=listbox])]:shrink [&>div:not(:has(>[role=listbox]))]:shrink-0`}
      triggerAriaLabel={label} triggerRender={triggerRender} trigger={trigger}
      footer={<>
        {!searchPending && search.isFetchingNextPage && <p role="status" className="px-2 py-2 text-caption text-muted-foreground"><LoaderCircle aria-hidden className="mr-1 inline size-3.5 animate-spin" />{t(($) => $.recipientPicker.loadingMore)}</p>}
        {!searchPending && search.hasNextPage && <button type="button" className="min-h-11 w-full rounded-md px-2 text-left text-caption text-muted-foreground hover:bg-accent hover:text-foreground" disabled={search.isFetchingNextPage} onClick={() => { searchInput.current?.focus(); void search.fetchNextPage(); }}>{t(($) => $.recipientPicker.loadMore)}</button>}
        {exactFooter}
      </>}
    >
      {isRelated && <p role="note" className="px-2 py-2 text-caption text-muted-foreground">{t(($) => $.recipientPicker.relatedHint)}</p>}
      {membersOnly && sourceMember === false && <p role="note" className="px-2 py-2 text-caption text-muted-foreground">{t(($) => $.recipientPicker.membersOnlyHint)}</p>}
      {searchPending && <p role="status" className="px-2 py-3 text-caption text-muted-foreground"><LoaderCircle aria-hidden className="mr-1 inline size-3.5 animate-spin" />{t(($) => $.recipientPicker.loading)}</p>}
      {!searchPending && search.isError && <CollaborationQueryState error={search.error} retry={() => {
        searchInput.current?.focus();
        if (search.isFetchNextPageError) void search.fetchNextPage();
        else void search.refetch();
      }} />}
      {!searchPending && !search.isError && allAccounts.length === 0 && <p className="px-2 py-3 text-center text-caption text-muted-foreground">{t(($) => $.recipientPicker.empty)}</p>}
      {list}
    </PropertyPicker>
  </div>;
}
