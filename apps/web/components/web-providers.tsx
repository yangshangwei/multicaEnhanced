"use client";

import { useAuthStore } from "@multica/core/auth";
import { PasswordForm } from "@multica/views/auth";
import { useMemo } from "react";
import { CoreProvider } from "@multica/core/platform";
import { usePreloadI18nNamespaces } from "@multica/core/i18n/react";
import { createBrowserCookieLocaleAdapter } from "@multica/core/i18n/browser";
import type { LocaleResources, SupportedLocale } from "@multica/core/i18n";
import { useWelcomeStore } from "@multica/core/onboarding";
import { loadLocaleNamespace } from "@multica/views/locales/namespace-loader";
import { useNavigation } from "@multica/views/navigation";
import packageJson from "../package.json";
import { AdminSessionBoundary } from "@/platform/admin-session-boundary";
import { WebNavigationProvider } from "@/platform/navigation";
import { WebScrollRestorationProvider } from "@/platform/scroll-restoration";
import { WebScopeShell } from "@/platform/scope-shell";
import {
  setLoggedInCookie,
  clearLoggedInCookie,
} from "@/features/auth/auth-cookie";
import { getWebKeepSignedInPreference } from "@/features/auth/login-credentials";
import { detectWebOS } from "@/platform/client-os";
import { loadOrCreateWebDeviceIdentity } from "@/features/auth/device-identity";
import { WebNotificationBridge } from "./web-notification-bridge";

// Legacy token in localStorage → keep this session in token mode so users who
// logged in before the cookie-auth migration stay authed. They migrate to
// cookie mode on their next logout/login cycle (logout clears multica_token).
// Sunset: once telemetry shows <1% of sessions still carry multica_token,
// delete this branch and hard-code `cookieAuth` — the localStorage token is
// XSS-exposed and is the exact thing the cookie migration exists to remove.
function hasLegacyToken(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.localStorage.getItem("multica_token"));
  } catch {
    return false;
  }
}

// Derive WebSocket URL from the page origin so self-hosted / LAN deployments
// work without an explicit runtime wsUrl. The Next.js runtime proxy handles
// /ws -> backend when the deployment keeps WebSockets same-origin.
function deriveWsUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

// Build-time version preferred (CI sets NEXT_PUBLIC_APP_VERSION to a git tag
// or sha so different deploys are distinguishable in server logs); fall back
// to the package.json version so local dev still reports something useful.
const WEB_VERSION =
  process.env.NEXT_PUBLIC_APP_VERSION || packageJson.version || "dev";

const ROUTE_SEGMENT_NAMESPACES: Record<string, readonly string[]> = {
  issues: ["issues", "editor", "labels", "page-guide", "selection-actions"],
  "my-issues": ["my-issues", "issues", "labels", "page-guide"],
  inbox: ["inbox", "issues", "page-guide"],
  triage: ["triage", "issues", "page-guide"],
  projects: ["projects", "issues", "page-guide"],
  iterations: ["projects", "issues"],
  agents: ["agents", "runtimes", "skills", "page-guide"],
  squads: ["squads", "agents", "page-guide"],
  skills: ["skills", "page-guide"],
  marketplace: ["skills", "page-guide"],
  mcp: ["skills", "page-guide"],
  runtimes: ["runtimes", "page-guide"],
  autopilots: ["autopilots", "agents", "page-guide"],
  settings: ["settings", "members", "billing", "usage"],
  members: ["members", "issues"],
  chat: ["chat", "editor"],
  docs: ["docs", "editor"],
  knowledge: ["knowledge", "editor"],
  billing: ["billing", "usage"],
  usage: ["usage"],
  changelog: ["changelog"],
};

const WORKSPACE_SHELL_LAZY_NAMESPACES = ["inbox", "collaboration", "settings"] as const;

function namespacesForWebPathname(pathname: string): string[] {
  const segments = pathname.split("/").filter(Boolean);
  const first = segments[0];
  if (!first) return [];
  if (first === "admin") return ["admin", "collaboration"];
  if (first === "account") {
    return ["collaboration", "inbox", "knowledge", "docs", "changelog"];
  }
  if (first === "billing") return ["billing"];
  if (
    first === "login" ||
    first === "usecases" ||
    first === "about" ||
    first === "contact-sales" ||
    first === "homepage" ||
    first === "changelog" ||
    first === "invite" ||
    first === "invitations" ||
    first === "onboarding" ||
    first === "workspaces" ||
    first === "join" ||
    first === "auth" ||
    first === "lark" ||
    first === "slack" ||
    first === "dingtalk" ||
    first === "wecom" ||
    first === "telegram"
  ) {
    return [];
  }
  // Workspace routes: `/:workspaceSlug/:section/...`
  const section = segments[1];
  const sectionNamespaces = section ? (ROUTE_SEGMENT_NAMESPACES[section] ?? []) : [];
  return Array.from(
    new Set([...WORKSPACE_SHELL_LAZY_NAMESPACES, ...sectionNamespaces]),
  );
}

function WebI18nRoutePreloader() {
  const { pathname } = useNavigation();
  const namespaces = useMemo(
    () => namespacesForWebPathname(pathname),
    [pathname],
  );
  usePreloadI18nNamespaces(namespaces);
  return null;
}

function AccountGate({children}: {children: React.ReactNode}) {
  const user = useAuthStore((s) => s.user);
  const authenticated = useAuthStore((s) => s.status === "authenticated");
  if (user?.requires_account_setup === true || user?.requires_password_change === true) {
    // Updating the user resumes the route tree immediately. Its auth guards
    // own navigation; this form may finish workspace loading after unmounting.
    return <PasswordForm mode={user.requires_account_setup ? "setup" : "change"} onSuccess={() => undefined} />;
  }
  return <>{authenticated && user && <WebNotificationBridge />}{children}</>;
}

export function WebProviders({
  children,
  locale,
  resources,
  apiBaseUrl,
  wsUrl,
}: {
  children: React.ReactNode;
  locale: SupportedLocale;
  resources: Record<string, LocaleResources>;
  apiBaseUrl?: string;
  wsUrl?: string;
}) {
  const cookieAuth = !hasLegacyToken();
  // Stable identity reference so downstream effects keyed on it don't see a
  // new object on every parent render.
  const identity = useMemo(
    () => ({ platform: "web", version: WEB_VERSION, os: detectWebOS() }),
    [],
  );
  const localeAdapter = useMemo(() => createBrowserCookieLocaleAdapter(), []);
  // Intranet device auth. Resolved once per mount and passed down whether or
  // not the deployment offers it: the capability is negotiated from
  // /api/config, so a browser that can present an id costs nothing on a
  // deployment with the switch off. Undefined during SSR and wherever
  // localStorage is unavailable, which leaves the normal login page in place.
  const deviceAuth = useMemo(
    () => loadOrCreateWebDeviceIdentity() ?? undefined,
    [],
  );
  return (
    <CoreProvider
      apiBaseUrl={apiBaseUrl}
      wsUrl={wsUrl || deriveWsUrl()}
      cookieAuth={cookieAuth}
      onLogin={() =>
        setLoggedInCookie({ persistent: getWebKeepSignedInPreference() })
      }
      onLogout={() => {
        // welcome-store holds the transient post-onboarding signal. Must
        // clear on logout so user B logging into the same browser doesn't
        // inherit user A's signal and have <WelcomeAfterOnboarding /> fire
        // listAgents / createIssue against a workspace user B doesn't even
        // belong to. The store's own docstring promises this reset; this
        // is where it gets wired.
        useWelcomeStore.getState().reset();
        clearLoggedInCookie();
      }}
      identity={identity}
      deviceAuth={deviceAuth}
      locale={locale}
      resources={resources}
      namespaceLoader={loadLocaleNamespace}
      localeAdapter={localeAdapter}
    >
      <WebNavigationProvider>
        <WebI18nRoutePreloader />
        <AdminSessionBoundary />
        <WebScrollRestorationProvider><AccountGate><WebScopeShell>{children}</WebScopeShell></AccountGate></WebScrollRestorationProvider>
      </WebNavigationProvider>
    </CoreProvider>
  );
}
