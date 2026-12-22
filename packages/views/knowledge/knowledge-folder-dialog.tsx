"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { useT } from "../i18n";

export const MAX_KNOWLEDGE_FOLDER_NAME_LENGTH = 120;
export const MAX_KNOWLEDGE_FOLDER_DESCRIPTION_LENGTH = 500;

export interface KnowledgeFolderDialogProps {
  open: boolean;
  mode: "create" | "rename";
  parentName?: string;
  initialName?: string;
  initialDescription?: string;
  isSubmitting?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: { name: string; description: string }) => Promise<void>;
}

/**
 * Shared modal for creating a knowledge base / subfolder (with required name
 * and optional summary) or renaming an existing folder.
 */
export function KnowledgeFolderDialog({
  open,
  mode,
  parentName,
  initialName = "",
  initialDescription = "",
  isSubmitting = false,
  onOpenChange,
  onSubmit,
}: KnowledgeFolderDialogProps) {
  const { t } = useT("knowledge");
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDescription(initialDescription);
  }, [initialDescription, initialName, open]);

  const isRootCreate = mode === "create" && !parentName;

  const title =
    mode === "rename"
      ? t(($) => $.folder_dialog.rename_title)
      : parentName
        ? t(($) => $.folder_dialog.create_sub_title, { parent: parentName })
        : t(($) => $.folder_dialog.create_kb_title);

  const nameLabel = isRootCreate
    ? t(($) => $.folder_dialog.create_kb_name_label)
    : t(($) => $.folder_dialog.name_label);

  const namePlaceholder = isRootCreate
    ? t(($) => $.folder_dialog.create_kb_name_placeholder)
    : t(($) => $.folder_dialog.name_placeholder);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || isSubmitting) return;
    await onSubmit({
      name: trimmedName,
      description: description.trim(),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        showMaximizeButton={false}
        closeLabel={t(($) => $.folder_dialog.cancel)}
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>

          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor={nameId}
                className="text-label font-medium text-foreground"
              >
                {nameLabel}
                <span aria-hidden="true" className="ml-0.5 text-destructive">
                  *
                </span>
              </label>
              <Input
                id={nameId}
                autoFocus
                required
                maxLength={MAX_KNOWLEDGE_FOLDER_NAME_LENGTH}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={namePlaceholder}
              />
            </div>

            {mode === "create" && (
              <div className="space-y-1.5">
                <label
                  htmlFor={descriptionId}
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.folder_dialog.description_label)}
                </label>
                <Textarea
                  id={descriptionId}
                  rows={3}
                  maxLength={MAX_KNOWLEDGE_FOLDER_DESCRIPTION_LENGTH}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t(($) => $.folder_dialog.description_placeholder)}
                />
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.folder_dialog.description_hint)}
                </p>
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t(($) => $.folder_dialog.cancel)}
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={!name.trim() || isSubmitting}
            >
              {mode === "rename"
                ? t(($) => $.folder_dialog.rename_submit)
                : t(($) => $.folder_dialog.create_submit)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
