"use client";

import { memo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { childIssuesOptions } from "@multica/core/issues/queries";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { AvatarGroup, AvatarGroupCount } from "@multica/ui/components/ui/avatar";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@multica/ui/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { ActorAvatar } from "../../common/actor-avatar";
import { matchesPinyin } from "../../editor/extensions/pinyin-match";
import { useT } from "../../i18n";
import { useIssueSubscribers } from "../hooks/use-issue-subscribers";

type ActivityT = ReturnType<typeof useT<"issues">>["t"];

// Shared by the subscribe button and the unsubscribe menu trigger so the two
// stay one control visually — they occupy the same slot and only differ in
// what a click does.
const SUBSCRIPTION_ACTION_CLASS =
  "text-caption text-muted-foreground hover:text-foreground transition-colors disabled:pointer-events-none disabled:opacity-50";

function SubscriberPopoverContent({
  members,
  agents,
  subscribers,
  toggleSubscriber,
  togglesDisabled,
  t,
}: {
  members: { user_id: string; name: string }[];
  agents: { id: string; name: string; archived_at?: string | null }[];
  subscribers: { user_type: string; user_id: string }[];
  toggleSubscriber: (
    id: string,
    type: "member" | "agent",
    subscribed: boolean,
  ) => void;
  /**
   * Every checkbox here is drawn from `subscribers`, which defaults to an empty
   * list until the query resolves — so an unresolved query renders everyone as
   * unsubscribed. Acting on that is not a harmless no-op: an explicit subscribe
   * rewrites the target's reason to 'manual' and clears any opt-out scope
   * (server/pkg/db/queries/subscriber.sql), which would quietly discard a
   * delegated subscription or someone's deliberate opt-out. So these rows wait
   * for a real answer, not just for the in-flight mutation (MUL-5714).
   */
  togglesDisabled: boolean;
  t: ActivityT;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();

  const uniqueMembers = members.filter(
    (m, i, arr) => arr.findIndex((x) => x.user_id === m.user_id) === i,
  );
  const activeAgents = agents.filter((a) => !a.archived_at);

  const filteredMembers = q
    ? uniqueMembers.filter(
        (m) => m.name.toLowerCase().includes(q) || matchesPinyin(m.name, q),
      )
    : uniqueMembers;
  const filteredAgents = q
    ? activeAgents.filter(
        (a) => a.name.toLowerCase().includes(q) || matchesPinyin(a.name, q),
      )
    : activeAgents;

  return (
    <PopoverContent align="end" className="w-64 p-0">
      <Command shouldFilter={false}>
        <CommandInput
          placeholder={t(($) => $.detail.change_subscribers_placeholder)}
          value={search}
          onValueChange={setSearch}
        />
        <CommandList className="max-h-64">
          {filteredMembers.length === 0 && filteredAgents.length === 0 && (
            <CommandEmpty>
              {t(($) => $.detail.no_subscribers_results)}
            </CommandEmpty>
          )}
          {filteredMembers.length > 0 && (
            <CommandGroup heading={t(($) => $.detail.members_group)}>
              {filteredMembers.map((m) => {
                const sub = subscribers.find(
                  (s) => s.user_type === "member" && s.user_id === m.user_id,
                );
                const isSubbed = !!sub;
                return (
                  <CommandItem
                    key={`member-${m.user_id}`}
                    onSelect={() =>
                      toggleSubscriber(m.user_id, "member", isSubbed)
                    }
                    disabled={togglesDisabled}
                    className="flex items-center gap-2.5"
                  >
                    <Checkbox
                      checked={isSubbed}
                      className="pointer-events-none"
                    />
                    <ActorAvatar
                      actorType="member"
                      actorId={m.user_id}
                      size="md"
                    />
                    <span className="truncate flex-1">{m.name}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          )}
          {filteredAgents.length > 0 && (
            <CommandGroup heading={t(($) => $.detail.agents_group)}>
              {filteredAgents.map((a) => {
                const sub = subscribers.find(
                  (s) => s.user_type === "agent" && s.user_id === a.id,
                );
                const isSubbed = !!sub;
                return (
                  <CommandItem
                    key={`agent-${a.id}`}
                    onSelect={() => toggleSubscriber(a.id, "agent", isSubbed)}
                    disabled={togglesDisabled}
                    className="flex items-center gap-2.5"
                  >
                    <Checkbox
                      checked={isSubbed}
                      className="pointer-events-none"
                    />
                    <ActorAvatar
                      actorType="agent"
                      actorId={a.id}
                      size="md"
                      showStatusDot
                    />
                    <span className="truncate flex-1">{a.name}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </PopoverContent>
  );
}

export interface IssueSubscribersControlProps {
  wsId: string;
  issueId: string;
  userId?: string;
}

/**
 * Isolated subscriber control boundary for the Activity section header.
 * Keeps `useIssueSubscribers`, `agentListOptions`, `memberListOptions`, and
 * `childIssuesOptions` child-count observation out of `OrdinaryIssueDetail`.
 */
export const IssueSubscribersControl = memo(function IssueSubscribersControl({
  wsId,
  issueId,
  userId,
}: IssueSubscribersControlProps) {
  const { t } = useT("issues");
  const { data: members = [] } = useQuery(memberListOptions(wsId));
  const { data: agents = [] } = useQuery(agentListOptions(wsId));
  const {
    subscribers,
    isSubscribed,
    subscriptionReason,
    subscriptionKnown,
    togglePending,
    subtreePending,
    toggleSubscribe: handleToggleSubscribe,
    toggleSubscriber,
    unsubscribeFromSubtree: handleUnsubscribeSubtree,
  } = useIssueSubscribers(issueId, userId);

  const {
    data: childIssues = [],
    isSuccess: childIssuesLoaded,
    isFetching: childIssuesFetching,
  } = useQuery(childIssuesOptions(wsId, issueId));
  // Whether this issue has sub-issues, as opposed to "we have not looked yet".
  // childIssuesOptions sets refetchOnMount: "always", so a cached snapshot is
  // re-fetched on every mount and isSuccess alone still describes the previous
  // visit. The unsubscribe control below picks a different server write from
  // this answer, so a defaulted or stale empty array must not count as "no
  // sub-issues" (MUL-5714).
  const childCountKnown = childIssuesLoaded && !childIssuesFetching;

  return (
    <div className="flex items-center gap-2">
      {/* A delegated subscription is one the user never opted into
          by hand — their agent created this issue for them. Saying
          so is what keeps it from reading as the product quietly
          adding them to things (MUL-5483). */}
      {isSubscribed && subscriptionReason === "delegated" && (
        <Tooltip>
          {/* Quiet surface, not plain body text: this is metadata
              explaining a state, and must not read as a second
              action sitting next to Unsubscribe. Uses the shared
              caption role rather than an ad-hoc size (MUL-5451). */}
          <TooltipTrigger className="cursor-default rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground">
            {t(($) => $.detail.delegated_subscription_badge)}
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-64">
            {t(($) => $.detail.delegated_subscription_hint)}
          </TooltipContent>
        </Tooltip>
      )}
      {/* Nothing until the subscribers query resolves: the default
          empty list reads as "not subscribed" for everyone, so
          rendering it flashes Subscribe at someone who is already
          subscribed, and a click landing in that window sends a
          subscribe instead of the unsubscribe they meant. An
          unresolved state is better shown as no control than as the
          wrong one (MUL-5714). */}
      {subscriptionKnown &&
        (!isSubscribed || (childCountKnown && childIssues.length === 0) ? (
          /* One button, no menu, when there is nothing for the
             subtree option to cover. This is the root-only path
             (opt_out_scope='issue'), NOT the subtree one: even at
             zero children the two are different server writes,
             because a subtree tombstone also keeps FUTURE children
             from re-subscribing the user
             (server/pkg/db/queries/subscriber.sql). Declining one
             issue must not silently opt someone out of a tree that
             does not exist yet. While the child count is unknown we
             keep the menu below — it never picks a scope for the
             user. */
          <button
            type="button"
            onClick={handleToggleSubscribe}
            disabled={togglePending || !userId}
            className={SUBSCRIPTION_ACTION_CLASS}
          >
            {isSubscribed
              ? t(($) => $.detail.unsubscribe)
              : t(($) => $.detail.subscribe)}
          </button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={togglePending || subtreePending || !userId}
              className={SUBSCRIPTION_ACTION_CLASS}
            >
              {t(($) => $.detail.unsubscribe)}
            </DropdownMenuTrigger>
            {/* onClick, not onSelect: Base UI's Menu.Item exposes no
                onSelect (that is the Radix spelling), and because its
                props extend the full div attribute set, an onSelect
                typechecks and silently lands on the DOM node as the
                native text-selection event — the handler never runs
                (MUL-5710). */}
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={handleToggleSubscribe}
                disabled={togglePending}
              >
                {t(($) => $.detail.unsubscribe_this)}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={handleUnsubscribeSubtree}
                disabled={subtreePending}
              >
                {t(($) => $.detail.unsubscribe_subtree)}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      <Popover>
        <PopoverTrigger className="cursor-pointer hover:opacity-80 transition-opacity">
          {subscribers.length > 0 ? (
            <AvatarGroup>
              {subscribers.slice(0, 4).map((sub) => (
                <ActorAvatar
                  key={`${sub.user_type}-${sub.user_id}`}
                  actorType={sub.user_type}
                  actorId={sub.user_id}
                  size="md"
                  enableHoverCard
                />
              ))}
              {subscribers.length > 4 && (
                <AvatarGroupCount>+{subscribers.length - 4}</AvatarGroupCount>
              )}
            </AvatarGroup>
          ) : (
            <span className="flex items-center justify-center h-6 w-6 rounded-full border border-dashed border-muted-foreground/30 text-muted-foreground">
              <Users className="h-3 w-3" />
            </span>
          )}
        </PopoverTrigger>
        <SubscriberPopoverContent
          members={members}
          agents={agents}
          subscribers={subscribers}
          toggleSubscriber={toggleSubscriber}
          togglesDisabled={!subscriptionKnown || togglePending || !userId}
          t={t}
        />
      </Popover>
    </div>
  );
});
