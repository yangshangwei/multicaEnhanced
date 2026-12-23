"use client";

import React from "react";

type DragDir = "left" | "top" | "corner";

interface ChatResizeHandlesProps {
  onDragStart: (e: React.PointerEvent, dir: DragDir) => void;
}

export function ChatResizeHandles({ onDragStart }: ChatResizeHandlesProps) {
  return (
    /* Left edge — resizes the right-docked context drawer horizontally */
    <div
      aria-hidden
      data-chat-resize-handle="left"
      onPointerDown={(e) => onDragStart(e, "left")}
      className="absolute left-0 top-0 bottom-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-border/80"
    />
  );
}
