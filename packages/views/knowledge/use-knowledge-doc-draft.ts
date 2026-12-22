"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { KnowledgeDocument } from "@multica/core/types";
import { copyText } from "@multica/ui/lib/clipboard";
import { useT } from "../i18n";
import type { FlattenedFolderOption } from "./folder-tree";

export const UNFILED_SELECT_VALUE = "__unfiled__";

export function sanitizeMentionLabel(title: string): string {
  return title.replaceAll("[", "(").replaceAll("]", ")").trim() || "Knowledge";
}

export interface KnowledgeDocSavePayload {
  folder_id?: string | null;
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
}

interface DraftSnapshot {
  id: string;
  updatedAt: string;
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
 * Dirty state is computed against the last synced revision (`baseSnapshot`),
 * never directly against the live `doc` prop. Incoming remote/agent updates
 * sync cleanly when there are no unsaved local edits instead of looking dirty
 * and getting overwritten by the 1s autosave timer.
 */
export function useKnowledgeDocDraft({
  doc,
  flatFolders,
  onSave,
  autosaveDelayMs = 1000,
}: UseKnowledgeDocDraftOptions) {
  const { t } = useT("knowledge");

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

  const isDirty = Boolean(
    doc &&
      baseSnapshot &&
      (title !== baseSnapshot.title ||
        summary !== baseSnapshot.summary ||
        content !== baseSnapshot.content ||
        folderId !== baseSnapshot.folderId ||
        tags.join("\0") !== baseSnapshot.tagsKey),
  );

  // Keep local state in sync when the document hydrates or updates remotely,
  // unless the user has unsaved local edits on the same document.
  useEffect(() => {
    if (!doc) return;
    const next = snapshotFromDoc(doc);
    if (baseSnapshot === null || baseSnapshot.id !== next.id) {
      setBaseSnapshot(next);
      setTitle(doc.title);
      setSummary(doc.summary);
      setContent(doc.content);
      setTags(doc.tags);
      setFolderId(next.folderId);
      return;
    }

    const remoteChanged =
      next.updatedAt !== baseSnapshot.updatedAt ||
      next.title !== baseSnapshot.title ||
      next.summary !== baseSnapshot.summary ||
      next.content !== baseSnapshot.content ||
      next.folderId !== baseSnapshot.folderId ||
      next.tagsKey !== baseSnapshot.tagsKey;

    if (remoteChanged && !isDirty) {
      setBaseSnapshot(next);
      setTitle(doc.title);
      setSummary(doc.summary);
      setContent(doc.content);
      setTags(doc.tags);
      setFolderId(next.folderId);
    }
  }, [baseSnapshot, doc, isDirty]);

  const buildPayload = useCallback(
    (): KnowledgeDocSavePayload => ({
      folder_id: folderId === UNFILED_SELECT_VALUE ? null : folderId,
      title: title.trim() || t(($) => $.list.untitled),
      summary: summary.trim(),
      content,
      tags,
    }),
    [content, folderId, summary, t, tags, title],
  );

  const handleManualSave = useCallback(async () => {
    if (!doc || !isDirty) return;
    const payload = buildPayload();
    try {
      await onSave(payload);
      setBaseSnapshot((prev) =>
        prev && prev.id === doc.id
          ? {
              ...prev,
              title,
              summary,
              content,
              folderId,
              tagsKey: tags.join("\0"),
            }
          : prev,
      );
    } catch {
      toast.error(t(($) => $.errors.save_failed));
    }
  }, [buildPayload, content, doc, folderId, isDirty, onSave, summary, t, tags, title]);

  const latestFlushRef = useRef<{
    isDirty: boolean;
    hasDoc: boolean;
    onSave: (payload: KnowledgeDocSavePayload) => Promise<void>;
    buildPayload: () => KnowledgeDocSavePayload;
  }>({
    isDirty,
    hasDoc: Boolean(doc),
    onSave,
    buildPayload,
  });
  latestFlushRef.current = {
    isDirty,
    hasDoc: Boolean(doc),
    onSave,
    buildPayload,
  };

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!doc || !isDirty) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void handleManualSave();
    }, autosaveDelayMs);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [autosaveDelayMs, doc, handleManualSave, isDirty]);

  // Flush pending local edits on unmount (e.g. rapid tab switch or back nav)
  // so edits typed within the autosave debounce window are not silently lost.
  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const { isDirty: dirty, hasDoc, onSave: save, buildPayload: makePayload } =
        latestFlushRef.current;
      if (dirty && hasDoc) {
        void save(makePayload()).catch(() => undefined);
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
