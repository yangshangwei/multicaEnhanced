"use client";

import { PageLoading } from "../../common/page-loading";
import { Inbox } from "lucide-react";
import { useT } from "../../i18n";

export function InboxResolving() {
  const { t } = useT("inbox");
  return (
    <PageLoading label={t(($) => $.unified.resolving)}>
      <div
        role="status"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center text-body text-muted-foreground motion-safe:animate-in fade-in fill-mode-backwards delay-100"
      >
        <span aria-hidden="true" className="relative shrink-0">
          <Inbox className="size-8" strokeWidth={1.5} />
          <span className="absolute top-0 right-0 size-2 rounded-full bg-brand ring-2 ring-background">
            <span className="absolute inset-0 animate-ping rounded-full bg-brand/60 [animation-duration:1.4s] motion-reduce:animate-none" />
          </span>
        </span>
        {t(($) => $.unified.resolving)}
      </div>
    </PageLoading>
  );
}
