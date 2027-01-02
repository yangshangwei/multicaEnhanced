"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { CHAT_MIN_W, CHAT_MIN_H, useChatStore } from "@multica/core/chat";
import type { ChatResizeDirection } from "./chat-resize-handles";

const INSET = 16;
type Direction = ChatResizeDirection | "move";
type Size = { width: number; height: number };
type Bounds = Size & { x: number; y: number };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function dragBounds(start: Bounds, area: Size, direction: Direction, dx: number, dy: number): Bounds {
  if (direction === "move") {
    return {
      ...start,
      x: clamp(start.x + dx, 0, area.width - start.width),
      y: clamp(start.y + dy, 0, area.height - start.height),
    };
  }

  // Only the grabbed edges move. The other edges anchor the minimum size.
  const { x, y } = start;
  const right = x + start.width;
  const bottom = y + start.height;
  const minWidth = Math.min(CHAT_MIN_W, area.width);
  const minHeight = Math.min(CHAT_MIN_H, area.height);
  const leftEdge = direction.includes("left") ? clamp(x + dx, 0, right - minWidth) : x;
  const topEdge = direction.includes("top") ? clamp(y + dy, 0, bottom - minHeight) : y;
  const rightEdge = direction.includes("right") ? clamp(right + dx, x + minWidth, area.width) : right;
  const bottomEdge = direction.includes("bottom") ? clamp(bottom + dy, y + minHeight, area.height) : bottom;
  return { x: leftEdge, y: topEdge, width: rightEdge - leftEdge, height: bottomEdge - topEdge };
}

export function useChatResize(windowRef: RefObject<HTMLDivElement | null>) {
  const chatWidth = useChatStore((s) => s.chatWidth);
  const chatHeight = useChatStore((s) => s.chatHeight);
  const position = useChatStore((s) => s.chatPosition);
  const isExpanded = useChatStore((s) => s.isExpanded);
  const isOpen = useChatStore((s) => s.isOpen);
  const setExpanded = useChatStore((s) => s.setExpanded);
  const [area, setArea] = useState<Size>({ width: 0, height: 0 });
  const [preview, setPreview] = useState<Bounds | null>(null);
  const cancelDrag = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const parent = windowRef.current?.parentElement;
    if (!parent) return;
    const measure = () => {
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      setArea((old) => old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [windowRef]);

  // A resize of the host invalidates the gesture's frame of reference.
  useLayoutEffect(() => () => cancelDrag.current?.(), [area, isOpen, isExpanded]);

  const width = clamp(chatWidth, CHAT_MIN_W, area.width);
  const height = clamp(chatHeight, CHAT_MIN_H, area.height);
  const normal = {
    width, height,
    x: clamp(position?.x ?? area.width - width - INSET, 0, area.width - width),
    y: clamp(position?.y ?? area.height - height - INSET, 0, area.height - height),
  };
  const bounds = isExpanded ? { ...area, x: 0, y: 0 } : preview ?? normal;
  const boundsReady = area.width > 0 && area.height > 0;

  function startDrag(event: ReactPointerEvent<HTMLElement>, direction: Direction) {
    if (isExpanded || !boundsReady || event.button !== 0 || !event.isPrimary || cancelDrag.current) return;
    event.preventDefault();
    const { currentTarget: handle, pointerId, clientX, clientY } = event;
    handle.setPointerCapture?.(pointerId);
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let next = normal;
    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      const dx = Math.round(pointer.clientX - clientX);
      const dy = Math.round(pointer.clientY - clientY);
      // Do not turn ordinary header clicks or a double click into a move.
      if (direction === "move" && next === normal && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
      next = dragBounds(normal, area, direction, dx, dy);
      setPreview(next);
    }
    function cancel() {
      controller.abort();
      cancelDrag.current = null;
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      setPreview(null);
    }
    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return;
      cancel();
      if (pointer.type !== "pointerup") return;
      const { x, y, width, height } = next;
      if (x === normal.x && y === normal.y && width === normal.width && height === normal.height) return;
      // A smaller host can temporarily constrain one or both dimensions.
      // Moving the window must not silently overwrite those preferences.
      useChatStore.getState().setChatBounds(
        x, y,
        width === normal.width ? chatWidth : width,
        height === normal.height ? chatHeight : height,
      );
    }
    cancelDrag.current = cancel;
    document.addEventListener("pointermove", move, options);
    document.addEventListener("pointerup", finish, options);
    document.addEventListener("pointercancel", finish, options);
    handle.addEventListener("lostpointercapture", finish, options);
    window.addEventListener("blur", cancel, options);
  }

  return {
    renderX: bounds.x, renderY: bounds.y, renderWidth: bounds.width, renderHeight: bounds.height,
    boundsReady, isDragging: preview !== null, toggleExpand: () => setExpanded(!isExpanded), startDrag,
  };
}
