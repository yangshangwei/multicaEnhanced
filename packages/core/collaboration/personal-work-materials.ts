import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { getApi } from "../api";
import { RECOVERY_REQUEST_TIMEOUT_MS, withRequestDeadline } from "../api/request-lifecycle";
import { collaborationKeys, CollaborationUnavailableError, protectCollaborationRead, type CollaborationScope } from "./access";
import { collaborationPollingInterval } from "./polling";
import { readKnowledgeSourceText, type KnowledgeSourceSelection } from "./knowledge-sources";
import { personalWorkPlainText } from "./personal-work-draft";
import { PersonalWorkSourceRefsSchema, type PersonalWorkSourceRef } from "./personal-work-schema";

export type PersonalWorkMaterialSelection = Extract<KnowledgeSourceSelection, { kind: "memory" | "comment" }>;
export interface PersonalWorkMaterial { reference: PersonalWorkSourceRef; content: string; latestVersion: string }

/** Only the authorized Query owns source text; explicit copying creates a separate human draft. */
export function personalWorkMaterialsOptions(client: QueryClient, scope: CollaborationScope, issueId: string, selected: readonly PersonalWorkMaterialSelection[]) {
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "personal-work-materials", selected] as const,
    staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: "always", refetchOnReconnect: "always", refetchInterval: collaborationPollingInterval, refetchIntervalInBackground: false,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, () => withRequestDeadline({ timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }, signal, async (readSignal) => {
      PersonalWorkSourceRefsSchema.parse(selected.map(({ issue_id, ...reference }) => {
        if (issue_id !== issueId) throw new CollaborationUnavailableError();
        return { ...reference, sha256: "0".repeat(64) };
      }));
      const materials: PersonalWorkMaterial[] = [];
      for (const source of selected) {
        const content = await readKnowledgeSourceText(source, readSignal);
        let latestVersion: string;
        if (source.kind === "memory") {
          const current = await getApi().getCollaborationMemory(issueId, { signal: readSignal });
          if (!current) throw new CollaborationUnavailableError();
          latestVersion = current.version;
        } else {
          const current = await getApi().getCollaborationComment(issueId, source.comment_id, { signal: readSignal });
          if (!current || current.deleted_at !== null || current.content_state === "omitted" || current.content_state === "deleted") throw new CollaborationUnavailableError();
          latestVersion = current.comment_revision;
        }
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
        readSignal.throwIfAborted();
        const sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
        const { issue_id: _issueId, ...identity } = source;
        materials.push({ reference: { ...identity, sha256 }, content, latestVersion });
      }
      return materials;
    })),
  });
}

export function personalWorkMaterialText(materials: readonly PersonalWorkMaterial[]): string {
  return materials.map((material) => personalWorkPlainText(material.content)).filter(Boolean).join("\n\n");
}
export function previewPersonalWorkMaterials(existing: string, materials: readonly PersonalWorkMaterial[], mode: "append" | "replace"): string {
  const selected = personalWorkMaterialText(materials);
  return mode === "replace" ? selected : !selected ? existing : existing ? `${existing}\n\n${selected}` : selected;
}
export function personalWorkMaterialSelection(issueId: string, sources: readonly PersonalWorkSourceRef[]): PersonalWorkMaterialSelection[] {
  return sources.map(({ sha256: _hash, ...source }) => ({ ...source, issue_id: issueId }));
}
