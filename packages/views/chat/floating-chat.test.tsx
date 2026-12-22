import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PopupVisibilityProvider } from "@multica/ui/components/ui/popup-visibility";

const mocks = vi.hoisted(() => ({
  enabled: true,
  isOpen: true,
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
  useChatStore: (select: (state: { floatingChatEnabled: boolean; isOpen: boolean }) => unknown) =>
    select({ floatingChatEnabled: mocks.enabled, isOpen: mocks.isOpen }),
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
vi.mock("./components/chat-fab", () => ({
  ChatFab: () => <div data-testid="chat-fab" />,
}));

import { FloatingChat } from "./floating-chat";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled = true;
  mocks.isOpen = true;
  mocks.pathname = "/account/inbox";
  mocks.explicitScope = { id: "ws-1", slug: "space" };
});

describe("FloatingChat", () => {
  it("binds and unbinds the explicit panel workspace slug and hides when inactive", async () => {
    const view = render(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(mocks.bindSlug).toHaveBeenCalledWith("space");
    expect(await screen.findByTestId("chat-window")).toHaveAttribute("data-autofocus", "false");
    expect(screen.getByTestId("chat-fab")).toBeInTheDocument();

    view.rerender(
      <PopupVisibilityProvider visible={false}>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(mocks.unbindSlug).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("chat-window")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chat-fab")).not.toBeInTheDocument();
  });

  it("defers ChatWindow mount until first open and enables autoFocusOnMount on demand", async () => {
    mocks.isOpen = false;
    const view = render(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(screen.queryByTestId("chat-window")).not.toBeInTheDocument();
    expect(screen.getByTestId("chat-fab")).toBeInTheDocument();

    mocks.isOpen = true;
    view.rerender(
      <PopupVisibilityProvider visible>
        <FloatingChat />
      </PopupVisibilityProvider>,
    );

    expect(await screen.findByTestId("chat-window")).toHaveAttribute("data-autofocus", "true");
  });
});
