"use client";

import { useEffect, useRef } from "react";
import { accountPath, inboxPath, legacyNotificationsToInbox, parseAccountPath } from "@multica/core/paths";
import { AccountWorkbenchPage } from "@multica/views/collaboration";
import { DocsPage } from "@multica/views/docs";
import { ChangelogPage } from "@multica/views/changelog";
import { InvalidInboxDestination } from "@multica/views/inbox";
import { currentPath, useNavigation } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import { formatDocumentTitle, SITE_TITLE } from "./document-title";

export function AccountWorkbenchRoute() {
  const { t } = useT("collaboration");
  const { t: inboxT } = useT("inbox");
  const { t: knowledgeT } = useT("knowledge");
  const { t: docsT } = useT("docs");
  const { t: changelogT } = useT("changelog");
  const navigation = useNavigation();
  const path = currentPath(navigation);
  const destination = parseAccountPath(path);
  const valid = destination !== null;
  const invalidInbox = !valid && navigation.searchParams.get("view") === "inbox";
  const legacyPath = destination?.view === "notifications" ? inboxPath(legacyNotificationsToInbox(destination)) : null;
  const normalized = useRef<string | null>(null);
  const title = formatDocumentTitle(destination?.help === "docs"
    ? docsT(($) => $.title)
    : destination?.help === "changelog"
      ? changelogT(($) => $.title)
      : destination?.view === "knowledge"
        ? knowledgeT(($) => $.page.title)
        : destination?.view === "inbox" || legacyPath
          ? inboxT(($) => $.page.title)
          : t(($) => $.page.title));
  useEffect(() => {
    document.title = title;
    return () => { if (document.title === title) document.title = SITE_TITLE; };
  }, [title, path]);
  useEffect(() => {
    if (legacyPath && normalized.current !== path) {
      normalized.current = path;
      navigation.replace(legacyPath);
    } else if (!valid && !invalidInbox) navigation.replace(accountPath());
  }, [valid, invalidInbox, legacyPath, path, navigation]);
  if (invalidInbox) return <InvalidInboxDestination />;
  if (destination?.help === "docs") return <DocsPage slug={destination.helpPage} />;
  if (destination?.help === "changelog") return <ChangelogPage />;
  return destination && !legacyPath ? <AccountWorkbenchPage destination={destination} administrationHref="/admin/collaboration" navigationInSidebar /> : null;
}
