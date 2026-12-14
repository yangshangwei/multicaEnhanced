import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { personalWorkMaterialSelection, personalWorkMaterialsOptions, previewPersonalWorkMaterials,
  type CollaborationIssue, type CollaborationScope, type PersonalWorkMaterialSelection, type PersonalWorkSourceRef } from "@multica/core/collaboration";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../i18n";
import { KnowledgeSourcePicker } from "./knowledge-source-picker";
import { KnowledgeSelect } from "./knowledge-controls";

/** Source text remains in protected Query data until the user explicitly copies the preview. */
export function PersonalWorkMaterials({ scope, issue, description, sources, observedVersions, disabled, onConfirm, onCancel }: {
  scope: CollaborationScope; issue: CollaborationIssue; description: string; sources: PersonalWorkSourceRef[]; disabled: boolean;
  observedVersions: string[];
  onConfirm: (description: string, sources: PersonalWorkSourceRef[], observedVersions: string[]) => void; onCancel: () => void;
}) {
  const { t } = useT("collaboration");
  const consentHintId = useId();
  const client = useQueryClient();
  const [selected, setSelected] = useState<PersonalWorkMaterialSelection[]>(() => personalWorkMaterialSelection(issue.id, sources));
  const [mode, setMode] = useState<"append" | "replace">("append");
  const [accepted, setAccepted] = useState<string | null>(null);
  const query = useQuery({ ...personalWorkMaterialsOptions(client, scope, issue.id, selected), enabled: selected.length > 0 && !disabled });
  const materials = !query.isError ? query.data : undefined;
  const finalText = materials ? previewPersonalWorkMaterials(description, materials, mode) : description;
  const identity = JSON.stringify([description, selected, mode, materials?.map((item) => [item.reference, item.latestVersion])]);
  const hasNewer = materials?.some((item) => item.reference.version !== item.latestVersion) === true;
  const retained = mode === "append" ? sources.filter((source) => !materials?.some((item) => JSON.stringify(item.reference) === JSON.stringify(source))) : [];
  const conflicting = retained.some((source) => materials?.some((item) => item.reference.kind === source.kind &&
    (source.kind === "memory" || item.reference.kind === "comment" && item.reference.comment_id === source.comment_id)));
  return <section className="min-w-0 space-y-3.5 rounded-lg border border-border bg-muted/35 p-3.5" aria-label={t(($) => $.personalWork.materials)}>
    <KnowledgeSourcePicker scope={scope} issue={issue} required selected={selected} disabled={disabled} onChange={(next) => {
      setAccepted(null); setSelected(next.filter((source): source is PersonalWorkMaterialSelection => source.kind === "memory" || source.kind === "comment"));
    }} />
    {query.isFetching && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.personalWork.materialsLoading)}</p>}
    {query.isError && <div role="alert" className="space-y-1.5 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-caption text-destructive-foreground"><p>{t(($) => $.personalWork.materialsUnavailable)}</p><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t(($) => $.personalWork.refresh)}</Button></div>}
    {materials?.map((item, index) => <section key={JSON.stringify(item.reference)} className="space-y-1.5 rounded-md border border-border bg-background p-2.5">
      <h4 className="text-caption font-medium text-foreground">{item.reference.kind === "memory" ? t(($) => $.memory.title) : t(($) => $.knowledge.comment)} · <span className="font-mono">{t(($) => $.knowledge.version, { version: item.reference.version })}</span></h4>
      <pre className="max-h-52 overflow-auto whitespace-pre-wrap font-sans text-body text-foreground [overflow-wrap:anywhere]" data-source-preview={index}>{item.content}</pre>
    </section>)}
    <KnowledgeSelect label={t(($) => $.personalWork.copyMode)} value={mode} disabled={disabled} triggerClassName="bg-background" items={[
      { value: "append", label: t(($) => $.personalWork.appendMaterials) }, { value: "replace", label: t(($) => $.personalWork.replaceMaterials) },
    ]} onChange={(value) => { if (value === "append" || value === "replace") { setMode(value); setAccepted(null); } }} />
    {conflicting && <p role="alert" className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-caption text-destructive-foreground">{t(($) => $.personalWork.replaceVersion)}</p>}
    {materials && <><p className="text-label font-medium text-foreground">{t(($) => $.personalWork.finalText)}</p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2.5 font-sans text-body text-foreground [overflow-wrap:anywhere]">{finalText}</pre>
      {hasNewer && <p role="status" className="text-caption text-warning-foreground">{t(($) => $.personalWork.newerSource)}</p>}
      <label className="flex cursor-pointer items-start gap-2 text-body text-foreground"><Checkbox className="mt-0.5" aria-required="true" checked={accepted === identity} disabled={disabled || query.isFetching} onCheckedChange={(checked) => setAccepted(checked ? identity : null)} /><span>{t(($) => $.personalWork.copyConsent)}</span></label>
      {accepted !== identity && <p id={consentHintId} className="text-caption text-muted-foreground">{t(($) => $.personalWork.copyConsentRequired)}</p>}
    </>}
    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" aria-describedby={materials?.length && accepted !== identity ? consentHintId : undefined} disabled={disabled || conflicting || !materials?.length || query.isFetching || accepted !== identity || retained.length + (materials?.length ?? 0) > 32} onClick={() => {
      if (materials?.length && !conflicting && !query.isError && !query.isFetching && accepted === identity) onConfirm(finalText, [...retained, ...materials.map((item) => item.reference)],
        [...retained.map((source) => observedVersions[sources.indexOf(source)] ?? source.version), ...materials.map((item) => item.latestVersion)]);
    }}>{t(($) => $.personalWork.copyMaterials)}</Button>
      {sources.length > 0 && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onConfirm(description, [], [])}>{t(($) => $.personalWork.clearSources)}</Button>}
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onCancel}>{t(($) => $.personalWork.cancel)}</Button></div>
  </section>;
}
