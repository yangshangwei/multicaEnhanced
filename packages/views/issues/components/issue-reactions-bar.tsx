"use client";

import { memo } from "react";
import { useActorName } from "@multica/core/workspace/hooks";
import { ReactionBar } from "@multica/ui/components/common/reaction-bar";
import { useIssueReactions } from "../hooks/use-issue-reactions";

export interface IssueReactionsBarProps {
  issueId: string;
  userId?: string;
}

/**
 * Isolated reaction boundary so `useIssueReactions` (query, mutation, and
 * realtime reaction listeners) never re-renders the surrounding issue detail.
 */
export const IssueReactionsBar = memo(function IssueReactionsBar({
  issueId,
  userId,
}: IssueReactionsBarProps) {
  const { getActorName } = useActorName();
  const { reactions, toggleReaction } = useIssueReactions(issueId, userId);

  return (
    <ReactionBar
      reactions={reactions}
      currentUserId={userId}
      onToggle={toggleReaction}
      getActorName={getActorName}
    />
  );
});
