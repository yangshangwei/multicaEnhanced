import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@multica/core/chat";
import { ChatResizeHandles } from "./chat-resize-handles";
import { useChatResize } from "./use-chat-resize";

vi.mock("@multica/core/chat", async (importOriginal) => {
  const chat = await importOriginal<typeof import("@multica/core/chat")>();
  return { ...chat, useChatStore: chat.createChatStore({
    storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
  }) };
});

function WindowHarness() {
  const ref = useRef<HTMLDivElement>(null);
  const { renderX, renderY, renderWidth, renderHeight, isDragging, startDrag, toggleExpand } = useChatResize(ref);
  return (
    <div ref={ref} data-testid="window" data-rect={[renderX, renderY, renderWidth, renderHeight].join(",")}
      data-dragging={isDragging}>
      <div data-testid="header" onPointerDown={(event) => startDrag(event, "move")} onDoubleClick={toggleExpand} />
      <ChatResizeHandles onDragStart={startDrag} />
    </div>
  );
}

const initial = useChatStore.getState();
const pointer = { button: 0, pointerId: 7, isPrimary: true, clientX: 300, clientY: 300 };
const move = (x: number, y: number, pointerId = pointer.pointerId) =>
  fireEvent.pointerMove(document, { pointerId, clientX: pointer.clientX + x, clientY: pointer.clientY + y });
const release = () => fireEvent.pointerUp(document, { pointerId: pointer.pointerId });

function setup() {
  let measure: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() {}
  });
  const mount = render(<WindowHarness />);
  const resize = (width: number, height: number) => {
    Object.defineProperties(mount.container, {
      clientWidth: { configurable: true, value: width },
      clientHeight: { configurable: true, value: height },
    });
    act(() => measure());
  };
  resize(1000, 800);
  const header = screen.getByTestId("header");
  const rect = () => screen.getByTestId("window").dataset.rect;
  return { ...mount, header, rect, resize };
}

beforeEach(() => {
  useChatStore.setState({ ...initial, isOpen: true }, true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("floating chat geometry", () => {
  it("starts inset at bottom right, previews a constrained move, then saves it once on release", () => {
    const { header, rect } = setup();
    expect(rect()).toBe("564,184,420,600");
    const save = vi.spyOn(useChatStore.getState(), "setChatBounds");
    fireEvent.pointerDown(header, pointer);
    move(-800, 500);
    expect(rect()).toBe("0,200,420,600");
    move(-300, -100);
    expect(rect()).toBe("264,84,420,600");
    expect(save).not.toHaveBeenCalled();
    release();
    expect(save).toHaveBeenCalledExactlyOnceWith(264, 84, 420, 600);
    expect(rect()).toBe("264,84,420,600");
  });

  it.each([
    ["left", "140,100,480,600"],
    ["right", "100,100,560,600"],
    ["top", "100,120,520,580"],
    ["bottom", "100,100,520,620"],
    ["top-left", "140,120,480,580"],
    ["top-right", "100,120,560,580"],
    ["bottom-left", "140,100,480,620"],
    ["bottom-right", "100,100,560,620"],
  ])("resizes from %s while anchoring the opposite edges", (edge, expected) => {
    useChatStore.setState({ chatPosition: { x: 100, y: 100 }, chatWidth: 520 });
    const { container, rect } = setup();
    fireEvent.pointerDown(container.querySelector(`[data-chat-resize-handle="${edge}"]`)!, pointer);
    move(40, 20);
    release();
    expect(rect()).toBe(expected);
  });

  it("keeps the opposite corner fixed at the minimum and maximum, even in a tiny host", () => {
    const { container, rect, resize } = setup();
    fireEvent.pointerDown(container.querySelector('[data-chat-resize-handle="top-left"]')!, pointer);
    move(500, 500);
    expect(rect()).toBe("624,364,360,420");
    move(-900, -900);
    release();
    expect(rect()).toBe("0,0,984,784");
    resize(310, 300);
    expect(rect()).toBe("0,0,310,300");
    resize(1000, 800);
    expect(rect()).toBe("0,0,984,784");
  });

  it("preserves the normal bounds through double-click, maximize, host size changes and restore", () => {
    useChatStore.setState({ chatPosition: { x: 260, y: 80 }, chatWidth: 550 });
    const { header, rect, resize } = setup();
    fireEvent.pointerDown(header, pointer);
    move(1, 1);
    release();
    fireEvent.doubleClick(header);
    expect(rect()).toBe("0,0,1000,800");
    resize(700, 630);
    expect(rect()).toBe("0,0,700,630");
    fireEvent.doubleClick(header);
    expect(rect()).toBe("150,30,550,600");
    resize(1000, 800);
    expect(rect()).toBe("260,80,550,600");
  });

  it("keeps a temporarily clipped height when dragging horizontally and cancels on host resize", () => {
    const { header, resize, rect } = setup();
    resize(1000, 510);
    fireEvent.pointerDown(header, pointer);
    move(-100, 0);
    release();
    expect(rect()).toBe("464,0,420,510");
    fireEvent.pointerDown(header, pointer);
    move(-100, 0);
    expect(screen.getByTestId("window")).toHaveAttribute("data-dragging", "true");
    resize(1000, 800);
    release();
    expect(screen.getByTestId("window")).toHaveAttribute("data-dragging", "false");
    expect(rect()).toBe("464,0,420,600");
  });

  it("ignores foreign pointers, rolls back cancelled moves and releases capture on unmount", () => {
    const { header, rect, unmount } = setup();
    header.setPointerCapture = vi.fn();
    header.hasPointerCapture = () => true;
    header.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(header, pointer);
    move(-100, -100, 8);
    expect(rect()).toBe("564,184,420,600");
    move(-100, -100);
    expect(rect()).toBe("464,84,420,600");
    fireEvent.pointerCancel(document, { pointerId: pointer.pointerId });
    expect(rect()).toBe("564,184,420,600");
    fireEvent.pointerDown(header, pointer);
    move(-40, 20);
    unmount();
    release();
    expect(header.releasePointerCapture).toHaveBeenCalledTimes(2);
    expect(useChatStore.getState().chatPosition).toBeNull();
  });
});
