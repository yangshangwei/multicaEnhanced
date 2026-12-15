"use client";

import { useRef, useState } from "react";
import { ArrowRight, Loader2, Search } from "lucide-react";
import type {
  McpServerTemplate,
  WorkspaceMcpServer,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { PageLoading } from "../common/page-loading";
import { useLocale, useT } from "../i18n";
import { mcpTransportLabel } from "../common/mcp-transport";
import { filterMcpTemplates, isUsableMcpTemplate, matchesMcpTemplate, mcpTemplateIdentity, mcpTemplateTransport, type McpCatalogSource } from "./mcp-catalog";
import { McpTemplateIcon } from "../common/mcp-template-icon";
import { useMcpServerTemplates } from "../settings/hooks/use-mcp-server-templates";
import { McpSetupDialog, type McpAgentContext } from "./mcp-setup-dialog";

export type McpCustomPreset = { name: string; config: Record<string, unknown> };

function usableTemplates(templates: McpServerTemplate[] | undefined) {
  return (templates ?? []).filter(isUsableMcpTemplate);
}

type McpTemplateCatalogProps = {
  workspaceId: string;
  servers: readonly WorkspaceMcpServer[] | undefined;
  canManage: boolean;
  onCustom: (preset: McpCustomPreset, finalFocus: () => HTMLElement | null) => void;
  agentContext?: McpAgentContext;
  active?: boolean;
};

export function McpTemplateCatalog({ active = true, ...props }: McpTemplateCatalogProps) {
  const templates = useMcpServerTemplates(props.workspaceId, { enabled: active, poll: active });
  return <McpTemplateCatalogContent {...props} active={active} templates={templates} />;
}

function McpTemplateCatalogContent({
  workspaceId,
  servers,
  canManage,
  onCustom,
  agentContext,
  active = true,
  templates,
}: McpTemplateCatalogProps & {
  templates: ReturnType<typeof useMcpServerTemplates>;
}) {
  const { t } = useT("settings");
  const locale = useLocale();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [source, setSource] = useState<McpCatalogSource>("all");
  const [selected, setSelected] = useState<McpServerTemplate | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const restoringFocus = useRef(true);
  const finalFocus = () => opener.current?.isConnected ? opener.current : searchInput.current;
  const usable = usableTemplates(templates.data);
  const sourced = filterMcpTemplates(usable, source, "all", "");
  const activeCategory = category === "all" || sourced.some((template) => template.category === category)
    ? category : "all";
  const matches = filterMcpTemplates(usable, source, activeCategory, search);
  const sources: { value: McpCatalogSource; label: string }[] = [
    { value: "all", label: t(($) => $.mcp.market.source_all) },
    { value: "deployment", label: t(($) => $.mcp.market.source_deployment) },
    { value: "builtin", label: t(($) => $.mcp.market.source_builtin) },
  ];
  const latest = selected ? usable.find((template) => mcpTemplateIdentity(template) === mcpTemplateIdentity(selected)) : undefined;
  // Offer only categories the loaded catalog uses: a deployment can withdraw
  // every recipe in one, and its filter would only lead to an empty result.
  const categories = [
    { value: "all", label: t(($) => $.mcp.market.all) },
    { value: "browser", label: t(($) => $.mcp.market.browser) },
    { value: "reasoning", label: t(($) => $.mcp.market.reasoning) },
    { value: "coding", label: t(($) => $.mcp.market.coding) },
    { value: "database", label: t(($) => $.mcp.market.database) },
    { value: "collaboration", label: t(($) => $.mcp.market.collaboration) },
    { value: "operations", label: t(($) => $.mcp.market.operations) },
    { value: "documentation", label: t(($) => $.mcp.market.documentation_category) },
  ].filter(
    (item) =>
      item.value === "all" ||
      sourced.some((template) => template.category === item.value),
  );
  return (
    <div className="@container/mcp-market min-w-0 space-y-4 pointer-coarse:[&_[data-slot=button]]:min-h-11 pointer-coarse:[&_[data-slot=button]]:min-w-11 pointer-coarse:[&_[data-slot=input]]:min-h-11" data-testid="mcp-market">
      <div className="space-y-2.5">
        <div className="flex min-w-0 flex-col gap-2.5 @4xl/mcp-market:flex-row @4xl/mcp-market:items-center @4xl/mcp-market:justify-between @4xl/mcp-market:gap-4">
          <div className="relative w-full min-w-0 @4xl/mcp-market:max-w-md @4xl/mcp-market:flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              ref={searchInput}
              type="search"
              className="pl-9"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={t(($) => $.mcp.market.search)}
              placeholder={t(($) => $.mcp.market.search)}
            />
          </div>
          <div role="group" className="flex min-w-0 flex-wrap items-center gap-2 @4xl/mcp-market:shrink-0" aria-label={t(($) => $.mcp.market.source_filter)}>
            <span className="text-caption text-muted-foreground">{t(($) => $.mcp.market.source_filter)}</span>
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-[3px]">
              {sources.map((item) => {
                const selectedSource = source === item.value;
                return (
                  <Button
                    key={item.value}
                    size="sm"
                    variant="ghost"
                    className={selectedSource
                      ? "h-7 rounded-md bg-background px-2.5 font-semibold text-foreground shadow-xs hover:bg-background"
                      : "h-7 rounded-md px-2.5 font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"}
                    aria-label={item.label}
                    aria-pressed={selectedSource}
                    onClick={() => {
                      setSource(item.value);
                      if (!filterMcpTemplates(usable, item.value, "all", "").some((template) => template.category === category)) setCategory("all");
                      if (item.value === "deployment") void templates.refetch();
                    }}
                  >
                    {item.label}
                    {templates.data !== undefined ? (
                      <span className="text-caption tabular-nums text-muted-foreground">
                        {filterMcpTemplates(usable, item.value, "all", "").length}
                      </span>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div
            role="group"
            className="flex w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto py-0.5 @3xl/mcp-market:w-auto @3xl/mcp-market:flex-1 @3xl/mcp-market:flex-wrap @3xl/mcp-market:overflow-visible @3xl/mcp-market:py-0"
            aria-label={t(($) => $.mcp.market.category_filter)}
          >
            <span className="mr-1.5 shrink-0 whitespace-nowrap text-caption text-muted-foreground">{t(($) => $.mcp.market.category_filter)}</span>
            {categories.map((item) => (
              <Button
                key={item.value}
                size="sm"
                variant={activeCategory === item.value ? "secondary" : "ghost"}
                className={activeCategory === item.value ? "font-semibold" : "font-normal text-muted-foreground hover:text-foreground"}
                aria-pressed={activeCategory === item.value}
                onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
                onClick={() => setCategory(item.value)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {templates.isRefetching && <PageLoading compact label={t(($) => $.mcp.market.catalog_loading)} />}
            <p role="status" aria-atomic="true" className="text-caption tabular-nums text-muted-foreground">
              {templates.data !== undefined
                ? t(($) => $.mcp.market.results_count, { count: matches.length })
                : ""}
            </p>
          </div>
        </div>
      </div>
      {templates.isPending ? (
        <PageLoading label={t(($) => $.mcp.market.catalog_loading)}>
          <p
            role="status"
            className="flex items-center gap-2 py-8 text-caption text-muted-foreground"
          >
            <Loader2
              className="size-4 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {t(($) => $.mcp.market.catalog_loading)}
          </p>
        </PageLoading>
      ) : null}
      {templates.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border p-4"
        >
          <p className="text-caption">{templates.data === undefined ? t(($) => $.mcp.market.catalog_error) : t(($) => $.mcp.market.catalog_refresh_error)}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void templates.refetch()}
          >
            {t(($) => $.mcp.market.retry)}
          </Button>
        </div>
      ) : null}
      {!templates.isPending && matches.length === 0 && !templates.isError ? (
        <div className="py-10 text-center">
          <p className="text-body font-medium">
            {source === "deployment" && sourced.length === 0
              ? t(($) => $.mcp.market.deployment_empty)
              : t(($) => $.mcp.market.no_results)}
          </p>
          {search || activeCategory !== "all" ? (
            <Button
              variant="ghost"
              className="mt-2"
              onClick={() => {
                setSearch("");
                setCategory("all");
              }}
            >
              {t(($) => $.mcp.market.clear_filters)}
            </Button>
          ) : source !== "deployment" ? (
            <p className="mt-2 text-caption text-muted-foreground">
              {t(($) => $.mcp.market.catalog_empty)}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 @2xl/mcp-market:grid-cols-2 @5xl/mcp-market:grid-cols-3">
        {matches.map((template) => {
          const related =
            servers?.filter((server) => matchesMcpTemplate(server, template)) ??
            [];
          const categoryLabel = categories.find(
            (item) => item.value === template.category,
          )?.label;
          const requiredInputs = (template.inputs ?? [])
            .filter((input) => input.required === true)
            .map((input) => input.label);
          const requirement = template.requirements?.find((item) => item.trim())?.trim();
          const preparation = requiredInputs.length > 0
            ? t(($) => $.mcp.market.preparation_inputs, { inputs: new Intl.ListFormat(locale).format(requiredInputs) })
            : requirement
              ? t(($) => $.mcp.market.preparation_requirement, { requirement })
              : undefined;
          return (
            <div
              key={mcpTemplateIdentity(template)}
              className="min-w-0 overflow-hidden rounded-xl border border-surface-border bg-card"
            >
              <button
                type="button"
                aria-label={t(($) => $.mcp.market.view, {
                  name: template.title || template.key,
                })}
                className="group flex h-full w-full flex-col items-start gap-2.5 rounded-xl p-4 text-left transition-colors hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foreground"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  restoringFocus.current = true;
                  setSelected(template);
                }}
              >
                <div className="flex w-full min-w-0 items-start gap-3">
                  <McpTemplateIcon templateKey={template.key} source={template.source} category={template.category} />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-title-sm font-medium [overflow-wrap:anywhere]">
                        {template.title || template.key}
                      </h3>
                      <ArrowRight
                        className="mt-1 size-3.5 shrink-0 text-faint-foreground transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transform-none"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground [overflow-wrap:anywhere]">
                      <span>
                        {categoryLabel ? <>{categoryLabel}{" · "}</> : null}
                        {mcpTransportLabel(mcpTemplateTransport(template))}
                      </span>
                      {template.source === "deployment" ? (
                        <span className="rounded-full bg-brand/8 px-1.5 py-0.5 text-micro font-medium text-info-foreground dark:bg-brand/12">
                          {t(($) => $.mcp.market.source_deployment)}
                        </span>
                      ) : null}
                    </p>
                  </div>
                </div>
                <p className="line-clamp-2 min-h-[2lh] text-body text-muted-foreground [overflow-wrap:anywhere]" title={template.description}>
                  {template.description}
                </p>
                {preparation ? (
                  <p className="mt-auto line-clamp-2 text-caption text-muted-foreground [overflow-wrap:anywhere]" title={preparation}>
                    {preparation}
                  </p>
                ) : null}
                {related.length > 0 ? (
                  <p className="break-all text-caption text-muted-foreground">
                    {t(($) => $.mcp.market.related)}:{" "}
                    {related.map((server) => server.name).join(", ")}
                  </p>
                ) : null}
              </button>
            </div>
          );
        })}
      </div>
      {selected ? (
        <McpSetupDialog
          active={active}
          finalFocus={() => restoringFocus.current ? finalFocus() : false}
          workspaceId={workspaceId}
          template={selected}
          available={latest !== undefined && latest.version === selected.version}
          latestTemplate={latest}
          catalogUnavailable={templates.isError}
          onRefresh={() => templates.refetch()}
          onReload={async () => {
            const result = await templates.refetch();
            if (result.isError) return false;
            const next = usableTemplates(result.data).find((template) => mcpTemplateIdentity(template) === mcpTemplateIdentity(selected));
            if (!next) return false;
            setSelected(next);
            return true;
          }}
          servers={servers}
          canManage={canManage}
          agentContext={agentContext}
          onClose={() => setSelected(null)}
          onCustom={(preset) => {
            restoringFocus.current = false;
            setSelected(null);
            onCustom(preset, finalFocus);
          }}
        />
      ) : null}
    </div>
  );
}
