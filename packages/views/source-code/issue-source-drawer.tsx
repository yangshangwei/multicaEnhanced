"use client";

import { ArrowUpRight, X } from "lucide-react";
import { useWorkspacePaths } from "@multica/core/paths";
import { useSourceCodeStore } from "@multica/core/source-code/store";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import ProjectSource from "./project-source";

interface IssueSourceDrawerProps {
  scopeKey: string;
  projectId: string;
  projectName: string;
  issueId: string;
  onClose: () => void;
}

export default function IssueSourceDrawer({ scopeKey, projectId, projectName, issueId, onClose }: IssueSourceDrawerProps) {
  const { t } = useT("issues");
  const paths = useWorkspacePaths();
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey]);
  const href = paths.projectCode(projectId, {
    resourceId: scope?.resourceId ?? undefined,
    subRepo: scope?.subRepoPath,
    path: scope?.activeFilePath ?? undefined,
    ref: scope?.selectedRef ?? undefined,
  });
  return (
    <aside aria-label={t(($) => $.detail.view_source)} className="flex h-full min-h-0 min-w-0 flex-col border-l bg-background">
      <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-body font-medium">{projectName || t(($) => $.detail.view_source)}</span>
        <AppLink href={href} className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
          title={t(($) => $.detail.open_project_source)} aria-label={t(($) => $.detail.open_project_source)}>
          <ArrowUpRight />
        </AppLink>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t(($) => $.detail.close_source)}>
          <X />
        </Button>
      </div>
      <ProjectSource projectId={projectId} projectName={projectName} issueId={issueId} scopeKey={scopeKey} />
    </aside>
  );
}
