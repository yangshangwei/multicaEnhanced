"use client";

/**
 * DocsPage — the in-app documentation reader.
 *
 * One component serves workspace-scoped docs routes and account-scoped help
 * destinations. Both share the nav tree, loading and failure states, and chrome,
 * so splitting them would mean maintaining multiple copies of the reader.
 *
 * The manifest is what makes the reader legible when things go wrong. It is a
 * property of the server build, so a deployment older than this feature answers
 * 404 on every docs route: that is "this server has no in-app docs" (an
 * explanation), not "loading failed" (a retry prompt), and the two are
 * distinguished on the error's status rather than lumped together.
 */

import { PageLoading } from "../common/page-loading";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, CircleAlert, FileQuestion, Search, ServerOff } from "lucide-react";
import { ApiError } from "@multica/core/api";
import { docsManifestOptions, docsPageOptions } from "@multica/core/docs";
import type { DocsManifest } from "@multica/core/docs";
import { useHelpPaths } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { CollectionPageState } from "../layout/collection-page";
import { PageHeader, PAGE_GUTTER } from "../layout/page-header";
import { AppLink, useNavigation } from "../navigation";
import { useT } from "../i18n";
import { DocsContent } from "./docs-content";
import { DocsSearchDialog } from "./docs-search-dialog";

export function DocsPage({ slug }: { slug?: string }) {
  const { t } = useT("docs");
  const paths = useHelpPaths();
  const navigation = useNavigation();
  const manifest = useQuery(docsManifestOptions());
  const page = useQuery(docsPageOptions(slug ?? ""));
  const [searchOpen, setSearchOpen] = useState(false);
  const [initialSearchQuery, setInitialSearchQuery] = useState("");
  const mainRef = useRef<HTMLElement>(null);
  const lastScrolledTargetRef = useRef<string | null>(null);

  // A 404 on the manifest means the route does not exist on this build; any
  // other failure is a request that could succeed on a retry.
  const unavailable =
    manifest.error instanceof ApiError && manifest.error.status === 404;

  const title = slug ? page.data?.title : manifest.data?.title;
  const searchAvailable = !unavailable && !manifest.isError;

  // Support `?q=` deep links (e.g. "Search in docs" from global Cmd+K).
  const requestedQuery = navigation.searchParams.get("q");
  const searchParamsString = navigation.searchParams.toString();
  useEffect(() => {
    if (!requestedQuery || !searchAvailable) return;
    setInitialSearchQuery(requestedQuery);
    setSearchOpen(true);
    const remaining = new URLSearchParams(searchParamsString);
    remaining.delete("q");
    const nextSearch = remaining.toString();
    navigation.replace(
      `${navigation.pathname}${nextSearch ? `?${nextSearch}` : ""}${navigation.hash}`,
      { preserveView: true },
    );
  }, [
    requestedQuery,
    searchAvailable,
    searchParamsString,
    navigation,
  ]);

  // Press `/` inside the docs reader to open docs search, unless typing in an
  // input or another dialog is already open.
  useEffect(() => {
    if (!searchAvailable) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || searchOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setInitialSearchQuery("");
      setSearchOpen(true);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchAvailable, searchOpen]);

  // Scroll the inner `<main>` reader to the requested heading anchor (or top of
  // a newly opened page) once the requested slug has rendered.
  useEffect(() => {
    const container = mainRef.current;
    if (!container) return;

    if (slug && (!page.data || page.data.slug !== slug)) return;

    const targetKey = `${slug ?? ""}|${navigation.hash}|${navigation.navigationKey ?? 0}`;
    if (lastScrolledTargetRef.current === targetKey) return;
    lastScrolledTargetRef.current = targetKey;

    const rawFragment = navigation.hash.startsWith("#")
      ? navigation.hash.slice(1)
      : navigation.hash;
    if (!rawFragment) {
      container.scrollTop = 0;
      return;
    }

    let targetId = rawFragment;
    try {
      targetId = decodeURIComponent(rawFragment);
    } catch {
      // Keep raw fragment if percent-encoding is malformed.
    }
    const target = Array.from(container.querySelectorAll<HTMLElement>("[id]")).find(
      (el) => el.id === targetId,
    );
    if (!target) return;

    const margin = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
    container.scrollTop = Math.max(
      0,
      container.scrollTop +
        target.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        margin,
    );
  }, [slug, page.data, navigation.hash, navigation.navigationKey]);

  const openSearch = () => {
    setInitialSearchQuery("");
    setSearchOpen(true);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BookOpen
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <h1 className="truncate text-body font-medium">
            {title || t(($) => $.title)}
          </h1>
          {(manifest.isRefetching || page.isRefetching) && <PageLoading compact />}
        </div>
        {searchAvailable ? (
          <Button
            variant="outline"
            size="sm"
            onClick={openSearch}
            aria-label={t(($) => $.search.trigger)}
            className="shrink-0 gap-1.5 lg:hidden"
          >
            <Search aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">{t(($) => $.search.trigger)}</span>
          </Button>
        ) : null}
        {manifest.data?.serverVersion ? (
          <span className="hidden shrink-0 font-mono text-caption text-muted-foreground md:inline">
            {t(($) => $.server_version, { version: manifest.data.serverVersion })}
          </span>
        ) : null}
      </PageHeader>

      {unavailable ? (
        <CollectionPageState
          icon={ServerOff}
          title={t(($) => $.unavailable.title)}
          description={t(($) => $.unavailable.description)}
          role="status"
        />
      ) : manifest.isError ? (
        <CollectionPageState
          icon={CircleAlert}
          title={t(($) => $.error.title)}
          description={t(($) => $.error.description)}
          tone="destructive"
          role="alert"
          actions={
            <Button variant="outline" size="sm" onClick={() => void manifest.refetch()}>
              {t(($) => $.error.retry)}
            </Button>
          }
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <DocsNav
            manifest={manifest.data}
            activeSlug={slug}
            loading={manifest.isPending}
            onOpenSearch={openSearch}
          />
          <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
            <div className={cn("mx-auto w-full max-w-3xl pb-16 pt-2", PAGE_GUTTER)}>
              {slug ? (
                page.isPending ? (
                  <DocsBodySkeleton />
                ) : page.isError ? (
                  <CollectionPageState
                    icon={FileQuestion}
                    title={t(($) => $.not_found.title)}
                    description={t(($) => $.not_found.description)}
                    role="status"
                    actions={
                      <Button variant="outline" size="sm" render={<AppLink href={paths.docs()} />}>
                        {t(($) => $.not_found.back)}
                      </Button>
                    }
                  />
                ) : (
                  <DocsContent body={page.data?.body ?? ""} />
                )
              ) : (
                <DocsIndex manifest={manifest.data} loading={manifest.isPending} />
              )}
            </div>
          </main>
        </div>
      )}

      {searchAvailable ? (
        <DocsSearchDialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          initialQuery={initialSearchQuery}
          manifest={manifest.data}
          currentPage={slug ? page.data : undefined}
        />
      ) : null}
    </div>
  );
}

/**
 * The section tree. Groups come from the source meta file's `---label---`
 * separators, so their order is editorial and must be preserved as given.
 */
function DocsNav({
  manifest,
  activeSlug,
  loading,
  onOpenSearch,
}: {
  manifest?: DocsManifest;
  activeSlug?: string;
  loading: boolean;
  onOpenSearch: () => void;
}) {
  const { t } = useT("docs");
  const paths = useHelpPaths();

  return (
    <nav
      aria-label={t(($) => $.title)}
      className="hidden w-60 shrink-0 border-r lg:flex lg:flex-col"
    >
      <div className="shrink-0 border-b px-3 py-2.5">
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label={t(($) => $.search.trigger)}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-input bg-transparent px-2.5 text-label text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2"
        >
          <Search aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left font-normal">
            {t(($) => $.search.trigger)}
          </span>
          <kbd className="hidden rounded border border-border px-1.5 py-0.5 font-mono text-micro text-muted-foreground xl:inline-block">
            {t(($) => $.search.shortcut)}
          </kbd>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-3">
        {loading ? (
          <div className="space-y-2 px-3">
            {Array.from({ length: 12 }, (_, i) => (
              <Skeleton key={i} className="h-6 w-full" />
            ))}
          </div>
        ) : (
          <ul className="space-y-5 px-3">
            {manifest?.groups.map((group, groupIndex) => (
              <li key={group.label ?? `group-${groupIndex}`}>
                {group.label ? (
                  <h2 className="px-2 pb-1.5 text-label font-semibold text-foreground">
                    {group.label}
                  </h2>
                ) : null}
                <ul className={group.label ? "pl-3" : undefined}>
                  {group.items.map((item) => {
                    const active = item.slug === activeSlug;
                    return (
                      <li key={item.slug}>
                        <AppLink
                          href={paths.docsPage(item.slug)}
                          aria-current={active ? "page" : undefined}
                          // Active is carried by weight and text colour, not by
                          // background alone: hover paints a background too, so a
                          // background-only active state visually downgrades the
                          // selected row the moment the pointer crosses it.
                          className={cn(
                            "relative flex min-h-8 items-center rounded-md px-2 py-1.5 text-label transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-2 pointer-coarse:min-h-11",
                            active
                              ? "bg-accent font-medium text-accent-foreground before:absolute before:left-0.5 before:top-1/2 before:h-3 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-foreground before:content-['']"
                              : "font-normal text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                            {item.title}
                          </span>
                        </AppLink>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}

/** The landing view: every section and page, so the tree is reachable without
 *  the sidebar the narrow layout hides. */
function DocsIndex({
  manifest,
  loading,
}: {
  manifest?: DocsManifest;
  loading: boolean;
}) {
  const { t } = useT("docs");
  const paths = useHelpPaths();
  const isEmpty = !loading && (manifest?.groups.length ?? 0) === 0;

  if (loading) return <DocsBodySkeleton />;
  if (isEmpty) {
    return (
      <CollectionPageState
        icon={FileQuestion}
        title={t(($) => $.index.empty)}
        role="status"
      />
    );
  }

  return (
    <div className="py-4">
      <p className="text-body text-muted-foreground">{t(($) => $.index.description)}</p>
      <p className="mt-1 text-caption text-muted-foreground">
        {t(($) => $.content_language_notice)}
      </p>
      <div className="mt-8 space-y-8">
        {manifest?.groups.map((group, groupIndex) => (
          <section key={group.label ?? `group-${groupIndex}`}>
            {group.label ? (
              <h2 className="text-body font-semibold">{group.label}</h2>
            ) : null}
            <ul className="mt-3 space-y-1">
              {group.items.map((item) => (
                <li key={item.slug}>
                  <AppLink
                    href={paths.docsPage(item.slug)}
                    className="group flex flex-col gap-0.5 rounded-lg px-3 py-2 transition-colors hover:bg-accent"
                  >
                    <span className="text-body font-medium">{item.title}</span>
                    {item.description ? (
                      <span className="text-caption text-muted-foreground">
                        {item.description}
                      </span>
                    ) : null}
                  </AppLink>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function DocsBodySkeleton() {
  return (
    <PageLoading className="min-h-64">
      <div className="space-y-3 py-6">
        <Skeleton className="h-7 w-1/2" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="mt-6 h-40 w-full" />
      </div>
    </PageLoading>
  );
}
