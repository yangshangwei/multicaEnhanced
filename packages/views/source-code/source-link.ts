import type { SourceCodeScopeState } from "@multica/core/source-code/store";

export function sourceLinkSelection(scope: SourceCodeScopeState | undefined) {
  return {
    resourceId: scope?.resourceId ?? undefined,
    subRepo: scope?.subRepoPath,
    path: scope?.activeFilePath ?? undefined,
    ref: scope?.selectedRef ?? undefined,
  };
}

export function formatSourcePathRef(
  path: string,
  lines?: { start: number; end?: number } | null,
  subRepoPath?: string,
): string {
  const fullPath = subRepoPath ? `${subRepoPath}/${path}` : path;
  if (!lines || !Number.isInteger(lines.start) || lines.start <= 0) {
    return fullPath;
  }
  const end =
    lines.end && Number.isInteger(lines.end) && lines.end > lines.start
      ? lines.end
      : undefined;
  return end ? `${fullPath}:L${lines.start}-L${end}` : `${fullPath}:L${lines.start}`;
}

export function buildSourceAbsoluteUrl(relativePath: string): string {
  if (
    typeof window !== "undefined" &&
    window.location &&
    /^https?:/i.test(window.location.origin)
  ) {
    return `${window.location.origin}${relativePath}`;
  }
  return relativePath;
}

