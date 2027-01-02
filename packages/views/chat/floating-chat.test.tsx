import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PopupVisibilityProvider } from "@multica/ui/components/ui/popup-visibility";

const mocks = vi.hoisted(() => ({
  enabled: true,
  isOpen: true,
  isMinimized: false,
  pathname: "/account/inbox",
  explicitScope: { id: "ws-1", slug: "space" } as { id: string; slug: string } | null,
  bindSlug: vi.fn(),
  unbindSlug: vi.fn(),
  chatWindowProps: vi.fn(),
}));

vi.mock("@multica/core/chat", () => ({
  bindChatHostWorkspaceSlug: (slug: string) => {
    mocks.bindSlug(slug);
    return mocks.unbindSlug;
  },
  useChatStore: (select: (state: { floatingChatEnabled: boolean; isOpen: boolean; isMinimized: boolean }) => unknown) =>
    select({ floatingChatEnabled: mocks.enabled, isOpen: mocks.isOpen, isMinimized: mocks.isMinimized }),
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ chat: () => "/space/chat" }),
  useWorkspaceScope: () => mocks.explicitScope,
}));
vi.mock("../navigation", () => ({
  useNavigation: () => ({ pathname: mocks.pathname }),
}));
vi.mock("./components/chat-window", () => ({
  ChatWindow: (props: { autoFocusOnMount?: boolean }) => {
    mocks.chatWindowProps(props);
    return <div data-testid="chat-window" data-autofocus={String(Boolean(props.autoFocusOnMount))} />;
  },
}));

import { FloatingChat } from "./floating-chat";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled = true;
  mocks.isOpen = true;
  mocks.isMinimized = false;
  mocks.pathname = "/account/inbox";
  mocks.explicitScope = { id: "ws-1", slug: "space" };
});

describe("FloatingChat", () => {
  it("restores a minimized workspace across panel remounts without duplicating the chat page", async () => {
    mocks.isOpen = false;
    mocks.isMinimized = true;
    const panel = document.createElement("div");
    const view = render(<FloatingChat container={panel} />);
    expect(await within(panel).findByTestId("chat-window")).toHaveAttribute("data-autofocus", "false");
    expect(view.container).toBeEmptyDOMElement();
    mocks.pathname = "/space/chat";
    view.rerender(<FloatingChat container={panel} />);
    expect(panel).toBeEmptyDOMElement();
    mocks.pathname = "/account";
    mocks.enabled = false;
    view.rerender(<FloatingChat container={panel} />);
    expect(panel).toBeEmptyDOMElement();
  });

  it("binds and unbinds the explicit panel workspace slug and hides when inactive", async () => {
    const view = render(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(mocks.bindSlug).toHaveBeenCalledWith("space");
    expect(await screen.findByTestId("chat-window")).toHaveAttribute("data-autofocus", "false");

    view.rerender(
      <PopupVisibilityProvider visible={false}>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(mocks.unbindSlug).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("chat-window")).not.toBeInTheDocument();
  });

  it("defers ChatWindow mount until first open and enables autoFocusOnMount on demand", async () => {
    mocks.isOpen = false;
    const view = render(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(screen.queryByTestId("chat-window")).not.toBeInTheDocument();

    mocks.isOpen = true;
    view.rerender(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(await screen.findByTestId("chat-window")).toHaveAttribute("data-autofocus", "true");
  });
});
