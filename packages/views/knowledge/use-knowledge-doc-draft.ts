"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type {
  KnowledgeDocument,
  KnowledgeDocumentKind,
} from "@multica/core/types";
import { copyText } from "@multica/ui/lib/clipboard";
import { useT } from "../i18n";
import type { FlattenedFolderOption } from "./folder-tree";

export const UNFILED_SELECT_VALUE = "__unfiled__";

export function sanitizeMentionLabel(title: string): string {
  return title.replaceAll("[", "(").replaceAll("]", ")").trim() || "Knowledge";
}

export interface KnowledgeDocSavePayload {
  folder_id?: string | null;
  kind?: KnowledgeDocumentKind;
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
}

interface DraftSnapshot {
  id: string;
  updatedAt: string;
  kind: KnowledgeDocumentKind;
  title: string;
  summary: string;
  content: string;
  folderId: string;
  tagsKey: string;
}

function snapshotFromDoc(doc: KnowledgeDocument): DraftSnapshot {
  return {
    id: doc.id,
    updatedAt: doc.updated_at,
    kind: doc.kind ?? "note",
    title: doc.title,
    summary: doc.summary,
    content: doc.content,
    folderId: doc.folder_id ?? UNFILED_SELECT_VALUE,
    tagsKey: doc.tags.join("\0"),
  };
}

export interface UseKnowledgeDocDraftOptions {
  doc: KnowledgeDocument | null;
  flatFolders: readonly FlattenedFolderOption[];
  onSave: (payload: KnowledgeDocSavePayload) => Promise<void>;
  autosaveDelayMs?: number;
}

/**
 * Shared draft-editing, revision-safe autosave, tag, folder-select, and
 * mention-copy controller used by both `KnowledgeWorkspaceDocPane` and
 * `KnowledgeDocumentEditorPane`.
 *
 * - Dirty state is computed against canonical payload values vs `baseSnapshot`
 *   so trailing whitespace in `title` or `summary` does not trigger trim-bounce
 *   cursor jumps when the server echoes the trimmed value.
 * - Saves are serialized via an in-flight mutex with a latest-wins follow-up
 *   flag so overlapping `Cmd+S`, autosave timer, and unmount flush calls never
 *   race or drop the latest keystroke.
 */
export function useKnowledgeDocDraft({
  doc,
  flatFolders,
  onSave,
  autosaveDelayMs = 1000,
}: UseKnowledgeDocDraftOptions) {
  const { t } = useT("knowledge");
  const untitledFallback = t(($) => $.list.untitled);

  const [kind, setKind] = useState<KnowledgeDocumentKind>(doc?.kind ?? "note");
  const [title, setTitle] = useState(doc?.title ?? "");
  const [summary, setSummary] = useState(doc?.summary ?? "");
  const [content, setContent] = useState(doc?.content ?? "");
  const [tags, setTags] = useState<string[]>(doc?.tags ?? []);
  const [tagInput, setTagInput] = useState("");
  const [folderId, setFolderId] = useState<string>(
    doc?.folder_id ?? UNFILED_SELECT_VALUE,
  );
  const [copiedRef, setCopiedRef] = useState(false);

  const [baseSnapshot, setBaseSnapshot] = useState<DraftSnapshot | null>(() =>
    doc ? snapshotFromDoc(doc) : null,
  );

  const canonicalTitle = title.trim() || untitledFallback;
  const canonicalSummary = summary.trim();
  const tagsKey = tags.join("\0");

  const isDirty = Boolean(
    doc &&
      baseSnapshot &&
      (kind !== baseSnapshot.kind ||
        canonicalTitle !== baseSnapshot.title ||
        canonicalSummary !== baseSnapshot.summary ||
        content !== baseSnapshot.content ||
        folderId !== baseSnapshot.folderId ||
        tagsKey !== baseSnapshot.tagsKey),
  );

  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const inFlightPayloadKeyRef = useRef<string | null>(null);
  const lastSeenDocRef = useRef<DraftSnapshot | null>(
    doc ? snapshotFromDoc(doc) : null,
  );

  const snapshotsEqual = (a: DraftSnapshot | null, b: DraftSnapshot): boolean =>
    Boolean(
      a &&
        a.id === b.id &&
        a.updatedAt === b.updatedAt &&
        a.kind === b.kind &&
        a.title === b.title &&
        a.summary === b.summary &&
        a.content === b.content &&
        a.folderId === b.folderId &&
        a.tagsKey === b.tagsKey,
    );

  // Keep local state in sync when the document hydrates or updates remotely,
  // unless the user has unsaved local edits or a save is currently in flight.
  // Compare against `lastSeenDocRef` first so an unchanged pre-save `doc` prop
  // never reverts freshly saved local state before the cache updates, and only
  // overwrite fields that genuinely diverged from `baseSnapshot` so trailing
  // spaces in title/summary survive trimmed server echoes.
  useEffect(() => {
    if (!doc) return;
    const next = snapshotFromDoc(doc);
    if (baseSnapshot === null || baseSnapshot.id !== next.id) {
      lastSeenDocRef.current = next;
      setBaseSnapshot(next);
      setKind(next.kind);
      setTitle(doc.title);
      setSummary(doc.summary);
      setContent(doc.content);
      setTags(doc.tags);
      setFolderId(next.folderId);
      return;
    }

    if (snapshotsEqual(lastSeenDocRef.current, next)) {
      return;
    }

    if (!isDirty && !savingRef.current) {
      lastSeenDocRef.current = next;
      if (next.kind !== baseSnapshot.kind) setKind(next.kind);
      if (next.title !== baseSnapshot.title) setTitle(doc.title);
      if (next.summary !== baseSnapshot.summary) setSummary(doc.summary);
      if (next.content !== baseSnapshot.content) setContent(doc.content);
      if (next.tagsKey !== baseSnapshot.tagsKey) setTags(doc.tags);
      if (next.folderId !== baseSnapshot.folderId) setFolderId(next.folderId);
      setBaseSnapshot(next);
    }
  }, [baseSnapshot, doc, isDirty]);

  const buildPayload = useCallback(
    (): KnowledgeDocSavePayload => ({
      folder_id: folderId === UNFILED_SELECT_VALUE ? null : folderId,
      kind,
      title: title.trim() || untitledFallback,
      summary: summary.trim(),
      content,
      tags,
    }),
    [content, folderId, kind, summary, tags, title, untitledFallback],
  );

  const latestRef = useRef({
    docId: doc?.id ?? null,
    isDirty,
    onSave,
    buildPayload,
    kind,
    canonicalTitle,
    canonicalSummary,
    content,
    folderId,
    tagsKey,
  });
  latestRef.current = {
    docId: doc?.id ?? null,
    isDirty,
    onSave,
    buildPayload,
    kind,
    canonicalTitle,
    canonicalSummary,
    content,
    folderId,
    tagsKey,
  };

  const payloadKeyOf = (
    docId: string,
    payload: KnowledgeDocSavePayload,
  ): string =>
    JSON.stringify([
      docId,
      payload.folder_id ?? null,
      payload.kind ?? "note",
      payload.title ?? "",
      payload.summary ?? "",
      payload.content ?? "",
      payload.tags ?? [],
    ]);

  const runSaveQueue = useCallback(async () => {
    const current = latestRef.current;
    if (!current.docId || !current.isDirty) return;

    if (savingRef.current) {
      return;
    }

    savingRef.current = true;
    try {
      let iteration = 0;
      while (mountedRef.current) {
        const snap = latestRef.current;
        if (!snap.docId) break;
        // On iteration 0 we require `snap.isDirty`; subsequent iterations are
        // reached only when `stillHasNewerChanges` detected edits after the
        // previous save before React committed the new `baseSnapshot`.
        if (iteration === 0 && !snap.isDirty) break;
        iteration += 1;

        const targetDocId = snap.docId;
        const payload = snap.buildPayload();
        const savedKind = payload.kind ?? "note";
        const savedTitle = payload.title ?? "";
        const savedSummary = payload.summary ?? "";
        const savedContent = payload.content ?? "";
        const savedFolderId =
          payload.folder_id === null || payload.folder_id === undefined
            ? UNFILED_SELECT_VALUE
            : payload.folder_id;
        const savedTagsKey = (payload.tags ?? []).join("\0");
        const key = payloadKeyOf(targetDocId, payload);
        inFlightPayloadKeyRef.current = key;

        try {
          await snap.onSave(payload);
        } catch {
          if (mountedRef.current) {
            toast.error(t(($) => $.errors.save_failed));
          }
          break;
        } finally {
          inFlightPayloadKeyRef.current = null;
        }

        if (!mountedRef.current) break;

        setBaseSnapshot((prev) =>
          prev && prev.id === targetDocId
            ? {
                ...prev,
                kind: savedKind,
                title: savedTitle,
                summary: savedSummary,
                content: savedContent,
                folderId: savedFolderId,
                tagsKey: savedTagsKey,
              }
            : prev,
        );

        // If further edits (including reverting back to the pre-save value)
        // arrived while the request was in flight, loop once more to persist
        // the latest state cleanly in order. Repeated Cmd+S with identical
        // state does not re-send a duplicate request.
        const after = latestRef.current;
        const stillHasNewerChanges =
          after.docId === targetDocId &&
          (after.kind !== savedKind ||
            after.canonicalTitle !== savedTitle ||
            after.canonicalSummary !== savedSummary ||
            after.content !== savedContent ||
            after.folderId !== savedFolderId ||
            after.tagsKey !== savedTagsKey);

        if (!stillHasNewerChanges) {
          break;
        }
      }
    } finally {
      savingRef.current = false;
    }
  }, [t]);

  const handleManualSave = useCallback(
    async (overrides?: Partial<KnowledgeDocSavePayload>) => {
      if (overrides?.content !== undefined && overrides.content !== latestRef.current.content) {
        const nextContent = overrides.content;
        setContent(nextContent);
        const prevBuild = latestRef.current.buildPayload;
        latestRef.current = {
          ...latestRef.current,
          content: nextContent,
          isDirty: true,
          buildPayload: () => ({ ...prevBuild(), ...overrides }),
        };
      }
      await runSaveQueue();
    },
    [runSaveQueue],
  );

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!doc || !isDirty) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void runSaveQueue();
    }, autosaveDelayMs);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [autosaveDelayMs, doc, isDirty, runSaveQueue]);

  // Flush pending local edits on unmount (e.g. rapid tab switch or back nav)
  // so edits typed within the autosave debounce window are not silently lost.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const { docId, isDirty: dirty, onSave: save, buildPayload: makePayload } =
        latestRef.current;
      if (dirty && docId) {
        const payload = makePayload();
        const key = payloadKeyOf(docId, payload);
        if (inFlightPayloadKeyRef.current !== key) {
          void save(payload).catch(() => undefined);
        }
      }
    };
  }, []);

  const copiedRefTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copiedRefTimerRef.current !== null) {
        window.clearTimeout(copiedRefTimerRef.current);
        copiedRefTimerRef.current = null;
      }
    };
  }, []);

  const folderSelectItems = useMemo(() => {
    const map: Record<string, string> = {
      [UNFILED_SELECT_VALUE]: t(($) => $.editor.folder_none),
    };
    for (const opt of flatFolders) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatFolders, t]);

  const handleAddTag = useCallback(() => {
    const cleaned = tagInput.trim().toLowerCase();
    if (!cleaned) return;
    setTags((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]));
    setTagInput("");
  }, [tagInput]);

  const handleCopyMention = useCallback(async () => {
    if (!doc) return;
    const label = sanitizeMentionLabel(title || doc.title);
    const md = `[@${label}](mention://knowledge/${doc.id})`;
    const ok = await copyText(md);
    if (ok) {
      setCopiedRef(true);
      toast.success(t(($) => $.editor.reference_copied));
      if (copiedRefTimerRef.current !== null) {
        window.clearTimeout(copiedRefTimerRef.current);
      }
      copiedRefTimerRef.current = window.setTimeout(() => {
        copiedRefTimerRef.current = null;
        setCopiedRef(false);
      }, 1800);
    }
  }, [doc, t, title]);

  return {
    kind,
    setKind,
    title,
    setTitle,
    summary,
    setSummary,
    content,
    setContent,
    tags,
    setTags,
    tagInput,
    setTagInput,
    folderId,
    setFolderId,
    copiedRef,
    isDirty,
    folderSelectItems,
    buildPayload,
    handleManualSave,
    handleAddTag,
    handleCopyMention,
  };
}
