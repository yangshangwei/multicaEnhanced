import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { accountPath, inboxPath, legacyNotificationsToInbox, parseAccountPath } from "@multica/core/paths";
import { setCurrentWorkspace } from "@multica/core/platform";
import { useAuthStore } from "@multica/core/auth";
import { AccountWorkbenchPage } from "@multica/views/collaboration";
import { DocsPage } from "@multica/views/docs";
import { ChangelogPage } from "@multica/views/changelog";
import { InvalidInboxDestination } from "@multica/views/inbox";
import { useNavigation } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";

/** Authenticated account scope never synthesizes workspace membership. */
export function DesktopAccountWorkbenchRoute() {
  const location = useLocation();
  const navigation = useNavigation();
  const path = `${location.pathname}${location.search}${location.hash}`;
  const destination = parseAccountPath(path);
  const user = useAuthStore((state) => state.user);
  const { t } = useT("collaboration");
  const { t: inboxT } = useT("inbox");
  const { t: knowledgeT } = useT("knowledge");
  const { t: docsT } = useT("docs");
  const { t: changelogT } = useT("changelog");
  const legacyPath = destination?.view === "notifications" ? inboxPath(legacyNotificationsToInbox(destination)) : null;
  const normalized = useRef<string | null>(null);
  const title = destination?.help === "docs"
    ? docsT(($) => $.title)
    : destination?.help === "changelog"
      ? changelogT(($) => $.title)
      : destination?.view === "knowledge"
        ? knowledgeT(($) => $.page.title)
        : destination?.view === "inbox" || legacyPath
          ? inboxT(($) => $.page.title)
          : t(($) => $.page.title);
  useEffect(() => { document.title = title; }, [title]);
  useEffect(() => {
    if (user && !user.requires_account_setup && !user.requires_password_change && legacyPath && normalized.current !== path) {
      normalized.current = path;
      navigation.replace(legacyPath);
    }
  }, [legacyPath, path, navigation, user]);
  setCurrentWorkspace(null, null);
  if (!user || user.requires_account_setup || user.requires_password_change) return null;
  if (!destination) return <InvalidInboxDestination />;
  if (legacyPath) return null;
  if (destination.help === "docs") return <DocsPage slug={destination.helpPage} />;
  if (destination.help === "changelog") return <ChangelogPage desktopVersion={window.desktopAPI.appInfo.version || null} />;
  return <AccountWorkbenchPage destination={destination} administrationHref={accountPath({ administration: true })} navigationInSidebar />;
}
