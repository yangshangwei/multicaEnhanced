import { Braces, Folder, FolderGit2, ListTree, Monitor } from "lucide-react";
import type { SourceInspection } from "@multica/core/types";
import { useT } from "../i18n";
import type { OutlineEntry } from "./outline";

export function SourceOutlinePanel({ projectName, info, subRepo, outline, onJump }: {
  projectName: string;
  info: SourceInspection;
  subRepo?: string;
  outline: OutlineEntry[];
  onJump: (line: number) => void;
}) {
  const { t } = useT("projects");
  const git = info.is_git_repo === true || !!subRepo;
  return (
    <div className="flex h-full flex-col bg-muted/10 text-label">
      <h3 className="flex h-11 shrink-0 items-center gap-2 px-4 font-medium">
        <ListTree className="size-4 text-muted-foreground" />{t(($) => $.sourceCode.outline)}
      </h3>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        {outline.length === 0 && <p className="px-2 text-muted-foreground">{t(($) => $.sourceCode.noOutline)}</p>}
        {outline.map(({ line, name }) => (
          <button type="button" key={line} onClick={() => onJump(line)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
            title={t(($) => $.sourceCode.jump, { line })}>
            <Braces className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
            <span className="font-mono text-caption text-muted-foreground">{line}</span>
          </button>
        ))}
      </div>
      <div className="space-y-1.5 border-t p-4 text-muted-foreground">
        <p className="truncate font-medium text-foreground" title={projectName}>{projectName}</p>
        <div className="flex items-center gap-1.5" title={subRepo || info.root_name}>
          {git ? <FolderGit2 className="size-3.5" /> : <Folder className="size-3.5" />}
          {git ? t(($) => $.sourceCode.repo) : t(($) => $.sourceCode.parent)}
        </div>
        {info.kind === "local_directory" && (
          <div className="flex items-center gap-1.5"><Monitor className="size-3.5" />{t(($) => $.sourceCode.local)}</div>
        )}
      </div>
    </div>
  );
}
