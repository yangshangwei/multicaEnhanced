"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { projectResourcesOptions, useProjectAccessStore } from "@multica/core/projects";
import { issueSourceSelectionOptions } from "@multica/core/source-code/queries";
import { getLocalSourceCodeAdapter } from "@multica/core/source-code/transport";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";
import { useNavigation } from "../navigation";
import { useLocalDaemonStatus } from "../platform/use-local-daemon-status";
import { SourceCodeWorkspace } from "./source-code-workspace";

interface ProjectSourceProps {
  projectId: string;
  projectName: string;
  issueId?: string;
  scopeKey: string;
  onAddSource?: () => void;
}

export default function ProjectSource({ projectId, projectName, issueId, scopeKey, onAddSource }: ProjectSourceProps) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const { searchParams } = useNavigation();
  const { daemonId } = useLocalDaemonStatus();
  const denied = useProjectAccessStore((state) => Boolean(
    state.denied[JSON.stringify([wsId, "*"])] || state.denied[JSON.stringify([wsId, projectId])] ||
    state.deleted[JSON.stringify([wsId, projectId])],
  ));
  const resources = useQuery({ ...projectResourcesOptions(wsId, projectId), enabled: !denied });
  const selection = useQuery({
    ...issueSourceSelectionOptions(wsId, projectId, issueId ?? ""),
    enabled: !!issueId && !denied && !!daemonId && !!getLocalSourceCodeAdapter() &&
      !!resources.data?.some((r) => r.resource_type === "local_directory" &&
        "daemon_id" in r.resource_ref && r.resource_ref.daemon_id === daemonId),
  });
  if (denied) return <p role="alert" className="p-4 text-body">{t(($) => $.management.permission_lost)}</p>;
  if (resources.isError) {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-body">
        {t(($) => $.sourceCode.unavailable)}
        <Button size="sm" variant="outline" onClick={() => void resources.refetch()}>{t(($) => $.sourceCode.retry)}</Button>
      </div>
    );
  }
  if (!resources.data || selection.isLoading) {
    return <p role="status" className="p-4 text-body text-muted-foreground">{t(($) => $.sourceCode.loading)}</p>;
  }
  const sources = resources.data.filter((resource) =>
    resource.resource_type === "github_repo" || resource.resource_type === "local_directory",
  );
  const recent = selection.data;
  const reviewSource = recent && sources.find((resource) => resource.id === recent.resource_id);
  const localReview = recent && !selection.isError && daemonId && reviewSource &&
    "daemon_id" in reviewSource.resource_ref && reviewSource.resource_ref.daemon_id === daemonId;
  const reviewSelection = localReview ? {
    resourceId: recent.resource_id,
    path: recent.path,
    subRepo: recent.repo_path || undefined,
    ref: recent.ref || undefined,
  } : undefined;
  const parsePositiveInt = (raw: string | null) => {
    if (!raw) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  };
  const initialSelection = issueId ? reviewSelection : {
    resourceId: searchParams?.get("resource") || undefined,
    subRepo: searchParams?.get("subRepo") || undefined,
    path: searchParams?.get("path") || undefined,
    ref: searchParams?.get("ref") || undefined,
    line: parsePositiveInt(searchParams?.get("line") ?? null),
    endLine: parsePositiveInt(searchParams?.get("endLine") ?? null),
  };
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
      <SourceCodeWorkspace
        projectId={projectId}
        projectName={projectName}
        mode={issueId ? "drawer" : "page"}
        scopeKey={scopeKey}
        sources={sources}
        initialSelection={initialSelection}
        onAddSource={onAddSource}
      />
    </div>
  );
}
