"use client";

import { useState } from "react";
import { PageGuideEntry } from "../../help/page-guide-entry";
import { useStore } from "zustand";
import { ListTodo } from "lucide-react";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { DOCS_SLUGS } from "@multica/core/docs";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  myIssuesRelationFromScope,
  myIssuesViewStore,
  type MyIssuesScope,
} from "@multica/core/issues/stores/my-issues-view-store";
import { PageHeader } from "../../layout/page-header";
import { IssueSurface } from "../../issues/surface/issue-surface";
import type { IssueSurfaceController } from "../../issues/surface/use-issue-surface-controller";
import { useViewBaseline } from "../../issues/surface/view-baseline-context";
import { useT } from "../../i18n";
import { MyIssuesHeader } from "./my-issues-header";
import { MyIssuesWelcome } from "./my-issues-welcome";
import { TableIssueSearch } from "../../issues/components/table-view-controls";

function MyIssuesEmpty({ controller, scope, confirmedEmpty = controller.isEmptyReadSuccessful }: {
  controller: IssueSurfaceController;
  scope: MyIssuesScope;
  confirmedEmpty?: boolean;
}) {
  const { t } = useT("my-issues");
  const paths = useWorkspacePaths();
  const baseline = useViewBaseline();

  if (!baseline && confirmedEmpty) {
    return (
      <MyIssuesWelcome
        scope={scope}
        docsHref={paths.docsPage(DOCS_SLUGS.issues)}
        onCreate={() => controller.openCreateIssue()}
      />
    );
  }

  return (
    <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-2 text-muted-foreground">
      <ListTodo className="h-10 w-10 text-faint-foreground" aria-hidden="true" />
      <p className="text-body">{t(($) => $.page.empty_title)}</p>
      <p className="text-caption">{t(($) => $.page.empty_description)}</p>
    </div>
  );
}

function MyIssuesPageContent() {
  const { t } = useT("my-issues");
  const { t: tIssues } = useT("issues");
  const paths = useWorkspacePaths();
  const user = useAuthStore((s) => s.user);
  const scope = useStore(myIssuesViewStore, (s) => s.scope);
  const setScope = useStore(myIssuesViewStore, (s) => s.setScope);
  const [search, setSearch] = useState("");

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <PageHeader>
        <ListTodo className="h-4 w-4 text-muted-foreground" />
        <h1 className="text-body font-medium">{t(($) => $.page.breadcrumb)}</h1>
        <PageGuideEntry context={{ id: "my-issues", variant: scope, docsHref: paths.docsPage(DOCS_SLUGS.issues) }} />
      </PageHeader>

      {user ? (
        <IssueSurface
          search={search}
          onSearchChange={setSearch}
          scope={{
            type: "my",
            userId: user.id,
            relation: myIssuesRelationFromScope(scope),
          }}
          modes={["board", "list", "table", "swimlane"]}
          batchToolbar="list"
          renderHeader={({ controller }) => (
            <MyIssuesHeader
              allIssues={controller.surfaceIssues}
              workingAgents={controller.workingAgents}
              scope={scope}
              onScopeChange={setScope}
              isRefreshing={controller.isRefreshing}
              facetCountsExact={controller.facetCountsExact}
              tableFacetCounts={controller.tableFacetCounts}
              onTableFacetChange={controller.setActiveTableFacet}
              searchControl={
                <TableIssueSearch
                  value={search}
                  onChange={setSearch}
                  placeholder={tIssues(($) => $.table.search_placeholder)}
                  clearLabel={tIssues(($) => $.table.search_clear)}
                  className="mr-1 w-full min-w-0 max-w-full sm:w-64"
                  inputClassName="h-8 max-md:h-11 max-md:text-title-sm max-md:pr-11 pointer-coarse:h-11 pointer-coarse:pr-11"
                  clearClassName="max-md:size-11 max-md:right-0 pointer-coarse:size-11 pointer-coarse:right-0"
                />
              }
            />
          )}
          renderEmpty={({ controller }) => <MyIssuesEmpty controller={controller} scope={scope} />}
          renderTableEmpty={({ controller }) => <MyIssuesEmpty controller={controller} scope={scope} confirmedEmpty />}
        />
      ) : null}
    </div>
  );
}

export function MyIssuesPage() {
  const wsId = useWorkspaceId();
  return <MyIssuesPageContent key={wsId} />;
}
