"use client";

import { PageLoading } from "../../common/page-loading";

import type { SettingsIntroductionProps } from "./settings-layout";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, GitBranch, Plug } from "lucide-react";
import { ApiError } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { composioToolkitsOptions } from "@multica/core/composio";
import { useConfigStore, useFeatureEnabled } from "@multica/core/config";
import { COMPOSIO_MCP_APPS_FLAG } from "@multica/core/feature-flags";
import { deriveGitHubSettings, githubInstallationsOptions } from "@multica/core/github";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { vcsConnectionsOptions } from "@multica/core/vcs";
import { memberListOptions } from "@multica/core/workspace/queries";
import { cn } from "@multica/ui/lib/utils";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { GitHubTab } from "./github-tab";
import { GitHubMark } from "./github-mark";
import { LarkTab } from "./lark-tab";
import { ComposioTab } from "./composio-tab";
import { DingTalkTab } from "./dingtalk-tab";
import { VCSTab } from "./vcs-tab";
import { WecomTab } from "./wecom-tab";
import { SettingsSection, SettingsTab } from "./settings-layout";
import { IntegrationChannelIcon } from "./integration-channel-icon";
import { buildSettingsHref, getRequestedIntegration } from "./settings-integration-navigation";
import { getSettingsQueryState, SettingsQueryFeedback } from "./settings-query-feedback";

const PROVIDER_TABS = {
  github: GitHubTab, vcs: VCSTab, lark: LarkTab,
  dingtalk: DingTalkTab, wecom: WecomTab,
};
type Provider = keyof typeof PROVIDER_TABS;
const CHANNELS = ["wecom", "lark", "dingtalk"] as const;
type CatalogEntry = { id: Provider; planned?: false } | {
  id: "ones" | "plane" | "kaneo" | "fuxin";
  planned: true;
};

export interface IntegrationsTabProps extends SettingsIntroductionProps {
  /** Controlled provider selection for embedded surfaces (e.g. unified settings modal) that must not mutate page URL search params. */
  selectedProvider?: string | null;
  onSelectProvider?: (provider: string | null) => void;
}

// Only the selected provider mounts its form. Composio keeps its existing
// deployment-gated surface and callback handling, outside this catalog change.
export function IntegrationsTab({ introduction, selectedProvider, onSelectProvider }: IntegrationsTabProps = {}) {
  const { t } = useT("settings");
  const navigation = useNavigation();
  const controlled = onSelectProvider !== undefined;
  const messagingEnabled = useConfigStore((s) => s.messagingIntegrationsEnabled);
  const vcsAvailable = useConfigStore((s) => s.vcsIntegrationAvailable);
  const composioEnabled = useFeatureEnabled(COMPOSIO_MCP_APPS_FLAG, false);
  const composioToolkits = useQuery({ ...composioToolkitsOptions(), enabled: composioEnabled });
  const composioUnconfigured = composioToolkits.data === undefined &&
    composioToolkits.error instanceof ApiError && composioToolkits.error.status === 503;
  const requested = controlled ? (selectedProvider ?? null) : getRequestedIntegration(navigation.searchParams);
  const availableProviders: Provider[] = ["github", ...(vcsAvailable ? ["vcs" as const] : []), ...(messagingEnabled ? CHANNELS : [])];
  // Config loads independently of auth. Keep gated deep links intact so a
  // slow config response can still reveal the requested, authorized detail.
  const selected = availableProviders.find((id) => id === requested);
  const catalogHref = controlled ? undefined : buildSettingsHref(navigation, "integrations");
  const previousProvider = useRef<Provider | null>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const backRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (selected) {
      previousProvider.current = selected;
      backRef.current?.focus();
    } else if (previousProvider.current) {
      cardRefs.current.get(previousProvider.current)?.focus();
      previousProvider.current = null;
    }
  }, [selected]);

  if (selected) {
    const ProviderTab = PROVIDER_TABS[selected];
    const backClassName = "inline-flex min-h-11 items-center gap-2 rounded-md text-body text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2";
    return (
      <div className="space-y-5 [overflow-wrap:anywhere]">
        {controlled ? (
          <button
            ref={(el) => { backRef.current = el; }}
            type="button"
            onClick={() => onSelectProvider(null)}
            className={backClassName}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t(($) => $.integrations.back)}
          </button>
        ) : (
          <AppLink ref={(el) => { backRef.current = el; }} href={catalogHref!} className={backClassName}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t(($) => $.integrations.back)}
          </AppLink>
        )}
        <SettingsTab introduction={introduction}
          title={<span className="flex items-center gap-3"><ProviderIcon id={selected} />{t(($) => $.integrations.providers[selected].name)}</span>}
          description={t(($) => $[selected].page_description)}
        >
          <ProviderTab />
        </SettingsTab>
      </div>
    );
  }

  const groups: { id: "code" | "tasks" | "chat"; entries: CatalogEntry[] }[] = [
    { id: "code", entries: [{ id: "github" }, ...(vcsAvailable ? [{ id: "vcs" as const }] : [])] },
    { id: "tasks", entries: [{ id: "ones", planned: true }, { id: "plane", planned: true }, { id: "kaneo", planned: true }] },
    { id: "chat", entries: [{ id: "fuxin", planned: true }, ...(messagingEnabled ? CHANNELS.map((id) => ({ id })) : [])] },
  ];

  return (
    <div className="@container [overflow-wrap:anywhere]">
      <SettingsTab introduction={introduction} title={t(($) => $.page.tabs.integrations)} description={t(($) => $.integrations.description)}>
        {requested && !selected && (
          <p role="status" className="text-body text-muted-foreground">{t(($) => $.integrations.unavailable)}</p>
        )}
        {groups.filter((group) => group.entries.length > 0).map((group) => (
          <SettingsSection key={group.id} title={t(($) => $.integrations.groups[group.id].title)} description={t(($) => $.integrations.groups[group.id].description)}>
            <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
              {group.entries.map((entry) => {
                const CatalogCard = entry.id === "github" ? GitHubIntegrationCard
                  : entry.id === "vcs" ? VCSIntegrationCard : IntegrationCard;
                return <CatalogCard key={entry.id} entry={entry}
                  href={entry.planned || controlled ? undefined : buildSettingsHref(navigation, "integrations", entry.id)}
                  onSelect={entry.planned || !controlled ? undefined : () => onSelectProvider(entry.id)}
                  registerRef={(element) => {
                    if (element) cardRefs.current.set(entry.id, element);
                    else cardRefs.current.delete(entry.id);
                  }} />;
              })}
            </div>
          </SettingsSection>
        ))}
        {composioEnabled && !composioUnconfigured && (
          <SettingsSection title={t(($) => $.composio.section_title)}>
            <ComposioTab />
          </SettingsSection>
        )}
      </SettingsTab>
    </div>
  );
}

type IntegrationCardProps = {
  entry: CatalogEntry;
  href?: string;
  onSelect?: () => void;
  registerRef: (element: HTMLElement | null) => void;
  status?: ReactNode;
};

function IntegrationCard({ entry, href, onSelect, registerRef, status }: IntegrationCardProps) {
  const { t } = useT("settings");
  const id = useId();
  const content = <>
    <span className="flex size-9 shrink-0 items-center justify-center" aria-hidden="true">
      {entry.planned ? <Plug className="size-6 text-muted-foreground" /> : <ProviderIcon id={entry.id} />}
    </span>
    <span className="min-w-0 flex-1 space-y-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={`${id}-title`} className="text-body font-semibold">{t(($) => $.integrations.providers[entry.id].name)}</span>
        <span id={`${id}-status`} className="inline-flex flex-wrap gap-1">
        {entry.planned && <StatusBadge>{t(($) => $.integrations.planned)}</StatusBadge>}
        {status}
        </span>
      </span>
      <span id={`${id}-description`} className="block text-caption leading-5 text-muted-foreground">{t(($) => $.integrations.providers[entry.id].description)}</span>
    </span>
    {!entry.planned && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
  </>;
  const className = "flex min-h-24 min-w-0 items-center gap-3 rounded-xl border border-surface-border px-4 py-4";
  const interactiveClassName = cn(className, "bg-card transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2");
  if (entry.planned) return <div className={className}>{content}</div>;
  if (onSelect) {
    return (
      <button type="button" ref={registerRef} onClick={onSelect} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description ${id}-status`} className={cn(interactiveClassName, "w-full text-left cursor-pointer")}>
        {content}
      </button>
    );
  }
  return (
    <AppLink ref={registerRef} href={href!} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description ${id}-status`} className={interactiveClassName}>
      {content}
    </AppLink>
  );
}

function ProviderIcon({ id }: { id: Provider }) {
  if (id === "github") return <GitHubMark className="size-7 shrink-0" aria-hidden="true" />;
  if (id === "vcs") return <GitBranch className="size-7 shrink-0 text-muted-foreground" aria-hidden="true" />;
  return <IntegrationChannelIcon channel={id} />;
}

function StatusBadge({ children, connected = false }: { children: ReactNode; connected?: boolean }) {
  return <span className={cn("rounded px-1.5 py-0.5 text-micro font-medium", connected ? "bg-success/10 text-success-foreground" : "bg-muted text-muted-foreground")}>{children}</span>;
}

function ConnectionStatus({ pending, error, connected, configured }: {
  pending: boolean; error: boolean; connected: boolean; configured: boolean;
}) {
  const { t } = useT("settings");
  const label = error ? "status_unavailable" : pending ? "loading" : connected ? "connected" : configured ? "not_connected" : "not_configured";
  if (!error && pending) return (
    <PageLoading compact label={t(($) => $.integrations.loading)}>
      <StatusBadge>{t(($) => $.integrations.loading)}</StatusBadge>
    </PageLoading>
  );
  return <StatusBadge connected={!pending && !error && connected}>{t(($) => $.integrations[label])}</StatusBadge>;
}

function GitHubIntegrationCard(props: IntegrationCardProps) {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const workspace = useCurrentWorkspace();
  const user = useAuthStore((s) => s.user);
  const members = useQuery(memberListOptions(wsId));
  const memberState = getSettingsQueryState(members);
  const canView = memberState.hasData && members.data?.some((member) => member.user_id === user?.id) === true;
  const installations = useQuery({ ...githubInstallationsOptions(wsId), enabled: !!wsId && canView });
  const installationState = getSettingsQueryState(installations);
  return <div className="space-y-2">
    <IntegrationCard {...props} status={<>
      <ConnectionStatus
        pending={members.isPending || (canView && installations.isPending)}
        error={memberState.failed || installationState.failed || (!members.isPending && !canView)}
        connected={installationState.hasData && (installations.data?.installations?.length ?? 0) > 0}
        configured={installations.data?.configured === true}
      />
      {" "}
      {workspace && !deriveGitHubSettings(workspace).enabled && <StatusBadge>{t(($) => $.integrations.features_off)}</StatusBadge>}
    </>} />
    {memberState.failed && <SettingsQueryFeedback
      query={members}
      loadingMessage={t(($) => $.query_feedback.permissions_loading)}
      errorMessage={t(($) => $.query_feedback.permissions_load_failed)}
      refreshMessage={t(($) => $.query_feedback.permissions_refresh_failed)}
    />}
    {canView && installationState.failed && <SettingsQueryFeedback
      query={installations}
      loadingMessage={t(($) => $.integrations.loading)}
      errorMessage={t(($) => $.integrations.load_failed, { provider: t(($) => $.github.section_title) })}
      refreshMessage={t(($) => $.integrations.refresh_failed, { provider: t(($) => $.github.section_title) })}
    />}
  </div>;
}

function VCSIntegrationCard(props: IntegrationCardProps) {
  const { t } = useT("settings");
  const wsId = useWorkspaceId();
  const connections = useQuery(vcsConnectionsOptions(wsId));
  const state = getSettingsQueryState(connections);
  return <div className="space-y-2">
    <IntegrationCard {...props} status={
      <ConnectionStatus pending={connections.isPending} error={state.failed} connected={state.hasData && (connections.data?.connections?.length ?? 0) > 0} configured={connections.data?.configured === true} />
    } />
    {state.failed && <SettingsQueryFeedback
      query={connections}
      loadingMessage={t(($) => $.integrations.loading)}
      errorMessage={t(($) => $.integrations.load_failed, { provider: t(($) => $.integrations.providers.vcs.name) })}
      refreshMessage={t(($) => $.integrations.refresh_failed, { provider: t(($) => $.integrations.providers.vcs.name) })}
    />}
  </div>;
}
