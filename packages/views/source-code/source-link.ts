import type { SourceCodeScopeState } from "@multica/core/source-code/store";

export function sourceLinkSelection(scope: SourceCodeScopeState | undefined) {
  return {
    resourceId: scope?.resourceId ?? undefined,
    subRepo: scope?.subRepoPath,
    path: scope?.activeFilePath ?? undefined,
    ref: scope?.selectedRef ?? undefined,
  };
}
