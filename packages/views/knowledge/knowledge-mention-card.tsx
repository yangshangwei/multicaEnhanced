"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { knowledgePath } from "@multica/core/paths";
import {
  knowledgeDocumentDetailOptions,
  knowledgeDocumentsOptions,
} from "@multica/core/knowledge";
import { cn } from "@multica/ui/lib/utils";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@multica/ui/components/ui/hover-card";
import { Badge } from "@multica/ui/components/ui/badge";
import { AppLink } from "../navigation";
import { useT } from "../i18n";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function safeKnowledgeDocumentHref(documentId: string): string {
  if (UUID_PATTERN.test(documentId)) {
    return knowledgePath({ knowledgeDocId: documentId });
  }
  return knowledgePath();
}

interface KnowledgeChipProps {
  documentId: string;
  fallbackLabel?: string;
  className?: string;
}

export function KnowledgeChip({
  documentId,
  fallbackLabel,
  className,
}: KnowledgeChipProps) {
  const { data: listData = [] } = useQuery({
    ...knowledgeDocumentsOptions({
      status: "active",
      include_content: false,
      limit: 200,
    }),
    staleTime: 60_000,
  });
  const matched = listData.find((doc) => doc.id === documentId);
  const label = matched?.title || fallbackLabel || documentId.slice(0, 8);

  return (
    <span
      data-slot="knowledge-chip"
      className={cn(
        "inline-flex max-w-60 items-center gap-1 rounded bg-muted px-1.5 py-0.5 align-baseline text-label font-medium text-foreground",
        className,
      )}
    >
      <BookOpen className="size-3 shrink-0 text-brand" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}

interface KnowledgeMentionCardProps {
  documentId: string;
  fallbackLabel?: string;
}

export function KnowledgeMentionCard({
  documentId,
  fallbackLabel,
}: KnowledgeMentionCardProps) {
  const { t } = useT("knowledge");
  const [hovered, setHovered] = useState(false);

  const { data: detail, isError } = useQuery({
    ...knowledgeDocumentDetailOptions(documentId),
    enabled: hovered && Boolean(documentId),
  });

  const href = safeKnowledgeDocumentHref(documentId);
  const title = detail?.title || fallbackLabel || t(($) => $.list.untitled);

  return (
    <HoverCard open={hovered} onOpenChange={setHovered}>
      <HoverCardTrigger
        render={
          <AppLink
            href={href}
            newTabTitle={title}
            className="knowledge-mention inline-flex align-middle no-underline"
          />
        }
      >
        <KnowledgeChip
          documentId={documentId}
          fallbackLabel={fallbackLabel}
          className="cursor-pointer transition-colors hover:bg-surface-hover"
        />
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-80 space-y-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <BookOpen
              className="size-3.5 shrink-0 text-brand"
              aria-hidden="true"
            />
            <span className="truncate text-label font-semibold text-foreground">
              {title}
            </span>
          </div>
          <Badge variant="secondary" className="shrink-0 text-micro">
            {t(($) => $.mention.badge)}
          </Badge>
        </div>

        {isError ? (
          <p className="text-caption text-muted-foreground">
            {t(($) => $.mention.unavailable)}
          </p>
        ) : (
          <>
            <p className="line-clamp-3 text-caption text-muted-foreground">
              {detail?.summary || t(($) => $.mention.no_summary)}
            </p>
            {detail && detail.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {detail.tags.slice(0, 4).map((tag) => (
                  <Badge
                    key={tag}
                    variant="outline"
                    className="h-5 px-1.5 text-micro font-normal"
                  >
                    #{tag}
                  </Badge>
                ))}
              </div>
            )}
          </>
        )}

        <div className="border-t border-border pt-2">
          <AppLink
            href={href}
            newTabTitle={title}
            className="text-caption font-medium text-brand hover:underline"
          >
            {t(($) => $.mention.open_note)}
          </AppLink>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
