"use client";

import { useId, type ReactNode } from "react";
import { Archive, AtSign, Bell, BookOpen, CheckCheck, ClipboardCheck, FileCheck2, GitBranch, Handshake, Inbox, MessageCircle, Send, UserRound, UsersRound } from "lucide-react";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { PageLoading } from "../common/page-loading";
import styles from "../issues/components/issue-welcome.module.css";
import exampleStyles from "../my-issues/components/my-issues-welcome.module.css";

const ICONS = {
  current: [Inbox, MessageCircle, Send],
  participating: [UsersRound, GitBranch, ClipboardCheck],
  notifications: [Bell, AtSign, Archive],
} as const;
const EXAMPLE_ICONS = {
  current: [UserRound, MessageCircle, FileCheck2],
  participating: [Handshake, MessageCircle, CheckCheck],
  notifications: [UserRound, AtSign, FileCheck2],
} as const;
const STEPS = ["first", "second", "third"] as const;

/** Presentation only: the owning page supplies the confirmed empty fact and action. */
export function CollaborationWelcome({ view, emptyMessage, action, embedded = false, refreshing = false }: {
  view: "current" | "participating" | "notifications";
  emptyMessage: string;
  action: ReactNode;
  embedded?: boolean;
  refreshing?: boolean;
}) {
  const { t } = useT("collaboration");
  const headingId = useId();
  const exampleId = useId();
  return <section className={cn("@container", embedded ? "min-h-full" : "min-h-0 flex-1 overflow-y-auto")} aria-labelledby={headingId}>
    <div className={styles.layout}>
      <div className={styles.intro}>
        <h2 id={headingId} className="text-balance text-display-sm font-semibold tracking-tight @md:text-display">
          {t(($) => $.welcome[view].title)}
        </h2>
        <p className="mt-4 flex items-center gap-2 text-body font-medium">
          {emptyMessage}
          {refreshing && <PageLoading compact />}
        </p>
        <p className="mt-2 max-w-[48ch] text-pretty text-body-lg leading-7 text-muted-foreground">
          {t(($) => $.welcome[view].description)}
        </p>
        <div className="mt-6">{action}</div>
        <details className="group/guide mt-2">
          <summary className={cn(buttonVariants({ variant: "ghost" }), "h-auto min-h-11 w-fit cursor-pointer gap-2 whitespace-normal px-3 [&::-webkit-details-marker]:hidden")}>
            <BookOpen aria-hidden="true" className="size-4" />
            {t(($) => $.welcome.guide.title)}
          </summary>
          <div className="mt-3 space-y-3 text-caption leading-6 text-muted-foreground">
            <p>{t(($) => $.welcome.guide.access)}</p>
            <ol className="list-decimal space-y-2 pl-5">
              {STEPS.map((step) => <li key={step}>{t(($) => $.welcome.guide[step])}</li>)}
            </ol>
          </div>
        </details>
        <ul className={styles.steps}>
          {STEPS.map((step, index) => {
            const Icon = ICONS[view][index]!;
            return <li key={step} className={styles.step}>
              <Icon className={styles.stepIcon} aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-body font-medium">{t(($) => $.welcome[view].steps[step].title)}</h3>
                <p className="mt-1 text-caption leading-5 text-muted-foreground">{t(($) => $.welcome[view].steps[step].description)}</p>
              </div>
            </li>;
          })}
        </ul>
      </div>
      <figure className={styles.example} aria-labelledby={exampleId}>
        <div className={exampleStyles.header}>
          <div className="min-w-0 flex-1">
            <h3 id={exampleId} className="text-title font-semibold">{t(($) => $.welcome.example.title)}</h3>
            <p className="mt-1 text-caption leading-5 text-muted-foreground">{t(($) => $.welcome[view].exampleDescription)}</p>
          </div>
          <span className={cn(styles.exampleLabel, "shrink-0")}>{t(($) => $.welcome.example.label)}</span>
        </div>
        <ol className={exampleStyles.list}>
          {STEPS.map((step, index) => {
            const Icon = EXAMPLE_ICONS[view][index]!;
            return <li key={step} className={exampleStyles.row}>
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-body font-medium [overflow-wrap:anywhere]">{t(($) => $.welcome[view].example[step].title)}</p>
                <p className="mt-1 text-caption leading-5 text-muted-foreground">{t(($) => $.welcome[view].example[step].description)}</p>
              </div>
            </li>;
          })}
        </ol>
        <figcaption className={cn(styles.caption, "border-t border-border leading-5")}>
          {t(($) => $.welcome[view].caption)}
        </figcaption>
      </figure>
    </div>
  </section>;
}
