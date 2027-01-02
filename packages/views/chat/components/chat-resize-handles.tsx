"use client";

import type { CSSProperties, PointerEvent } from "react";

const handles = {
  left: "left-0 inset-y-4 w-2 cursor-ew-resize",
  right: "right-0 inset-y-4 w-2 cursor-ew-resize",
  top: "top-0 inset-x-4 h-2 cursor-ns-resize",
  bottom: "bottom-0 inset-x-4 h-2 cursor-ns-resize",
  "top-left": "top-0 left-0 size-4 cursor-nwse-resize",
  "top-right": "top-0 right-0 size-4 cursor-nesw-resize",
  "bottom-left": "bottom-0 left-0 size-4 cursor-nesw-resize",
  "bottom-right": "bottom-0 right-0 size-4 cursor-nwse-resize",
};

export type ChatResizeDirection = keyof typeof handles;

interface ChatResizeHandlesProps {
  onDragStart: (e: PointerEvent<HTMLElement>, dir: ChatResizeDirection) => void;
}

export function ChatResizeHandles({ onDragStart }: ChatResizeHandlesProps) {
  return (Object.keys(handles) as ChatResizeDirection[]).map((edge) => (
    <div
      key={edge}
      aria-hidden
      data-chat-resize-handle={edge}
      onPointerDown={(event) => onDragStart(event, edge)}
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      className={`absolute z-20 touch-none select-none text-muted-foreground hover:text-foreground ${handles[edge]}`}
    >
      {edge === "bottom-right" && (
        <svg className="pointer-events-none size-3" viewBox="0 0 12 12" stroke="currentColor" strokeLinecap="round">
          <path d="M3 10 10 3M7 10 10 7" />
        </svg>
      )}
    </div>
  ));
}
