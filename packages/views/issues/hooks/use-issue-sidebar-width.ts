"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Layout, PanelImperativeHandle } from "react-resizable-panels";
import { defaultStorage } from "@multica/core/platform";

type SidebarTab = "trace" | "properties" | "source";
type Preference = { pixels: number; wide: boolean };

export const DEFAULT_SIDEBAR_WIDTH = 320;
const MIN_SIDEBAR_WIDTH = 260;
const MIN_CONTENT_WIDTH = 480;

function readPreference(key: string): Preference | undefined {
  try {
    const saved = JSON.parse(defaultStorage.getItem(key) ?? "null");
    if (Number.isFinite(saved?.pixels) && saved.pixels >= MIN_SIDEBAR_WIDTH) {
      return { pixels: saved.pixels, wide: saved.wide === true };
    }
  } catch {
    // Storage may be disabled or contain an invalid preference.
  }
  return undefined;
}

export function issueSidebarBounds(width: number) {
  // Embedded details can be narrower than the desktop breakpoint.
  const sidebar = Math.min(MIN_SIDEBAR_WIDTH, width / 2);
  const content = width < MIN_CONTENT_WIDTH + MIN_SIDEBAR_WIDTH ? width / 2 : MIN_CONTENT_WIDTH;
  const max = width - content;
  return { sidebar, content, max, wide: Math.min(max, Math.round(width * 0.6)) };
}

export function useIssueSidebarWidth({
  layoutId, tab, panelRef, open, defaultLayout, onLayoutChanged,
}: {
  layoutId: string;
  tab: SidebarTab;
  panelRef: RefObject<PanelImperativeHandle | null>;
  open: boolean;
  defaultLayout: Layout | undefined;
  onLayoutChanged: (layout: Layout) => void;
}) {
  const [group, setGroup] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [initialWidth, setInitialWidth] = useState(0);
  const handle = useRef<HTMLDivElement>(null);
  const measurement = useRef<HTMLSpanElement>(null);
  const dragging = useRef(false);
  const key = `${layoutId}:width:${tab}`;
  const [preferences, setPreferences] = useState(() => ({
    trace: readPreference(`${layoutId}:width:trace`),
    properties: readPreference(`${layoutId}:width:properties`),
    source: readPreference(`${layoutId}:width:source`),
  }));
  // Only use the previous shared percentage as a migration fallback. The
  // group's current layout also changes on collapse and window resize.
  const [legacy] = useState(() =>
    !preferences.trace && !preferences.properties ? defaultLayout?.sidebar : undefined,
  );
  const bounds = issueSidebarBounds(width);
  const preference = preferences[tab];
  const preferred = preference?.pixels ?? (tab === "source" ? Math.round(width * 0.52) : legacy && initialWidth
    ? Math.max(MIN_SIDEBAR_WIDTH, Math.round(initialWidth * legacy / 100))
    : DEFAULT_SIDEBAR_WIDTH);
  const target = preference?.wide ? bounds.wide : Math.min(preferred, bounds.max);

  useLayoutEffect(() => {
    if (!group) return;
    const measure = () => {
      const next = group.clientWidth;
      if (!next) return;
      setInitialWidth((previous) => previous || next);
      setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    return () => observer.disconnect();
  }, [group]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (open && group && target && panel) {
      const apply = () => {
        panel.resize(target);
        if (measurement.current) measurement.current.textContent = Math.round(target) + " px";
      };
      apply();
      // Panels re-register after their minSize changes at the compact breakpoint.
      if (Math.abs(panel.getSize().inPixels - target) > 1) {
        const frame = requestAnimationFrame(apply);
        return () => cancelAnimationFrame(frame);
      }
    }
    return undefined;
  }, [group, open, panelRef, tab, target, width]);

  function save(next: Preference) {
    setPreferences((prev) => ({ ...prev, [tab]: next }));
    try {
      defaultStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep the in-memory choice when storage is unavailable.
    }
  }

  function setPixels(pixels: number) {
    save({ pixels: Math.max(MIN_SIDEBAR_WIDTH, pixels), wide: false });
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const panel = panelRef.current;
    if (!panel || panel.isCollapsed()) return;
    event.preventDefault();
    if (event.key === "Home" || event.key === "End") {
      setPixels(event.key === "Home" ? bounds.max : bounds.sidebar);
      return;
    }
    const step = event.shiftKey ? 40 : 8;
    const current = Math.round(panel.getSize().inPixels);
    const next = current + (event.key === "ArrowLeft" ? step : -step);
    setPixels(Math.min(bounds.max, next));
  }

  const reset = () => setPixels(DEFAULT_SIDEBAR_WIDTH);
  const action: "restore" | "reset" | "widen" = preference?.wide
    ? "restore"
    : target >= bounds.wide
      ? "reset"
      : "widen";

  return {
    action,
    toggleWidth: () => action === "reset" ? reset() : save({ pixels: preferred, wide: !preference?.wide }),
    contentMin: width && width < MIN_CONTENT_WIDTH + MIN_SIDEBAR_WIDTH ? "50%" : MIN_CONTENT_WIDTH,
    sidebarMin: width ? bounds.sidebar : MIN_SIDEBAR_WIDTH,
    measurement,
    groupProps: {
      elementRef: setGroup,
      onLayoutChange(layout: Layout) {
        if (handle.current?.dataset.separator === "active") dragging.current = true;
        if (measurement.current && group && layout.sidebar !== undefined) {
          measurement.current.textContent = Math.round(group.clientWidth * layout.sidebar / 100) + " px";
        }
      },
      onLayoutChanged(layout: Layout) {
        if (tab !== "source") onLayoutChanged(layout);
        if (dragging.current && group && layout.sidebar) {
          setPixels(Math.round(group.clientWidth * layout.sidebar / 100));
        }
        dragging.current = false;
      },
    },
    handleProps: {
      elementRef: handle,
      onDoubleClick: reset,
      onKeyDownCapture: handleKey,
    },
  };
}
