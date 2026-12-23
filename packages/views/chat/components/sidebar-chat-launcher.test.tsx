import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { useChatStore } from "@multica/core/chat";
import type { Workspace } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { SidebarChatLauncher } from "./sidebar-chat-launcher";

const navState = vi.hoisted(() => ({ pathname: "/acme/issues" }));

vi.mock("../../navigation", () => ({
  useNavigation: () => ({ pathname: navState.pathname }),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: {
    listChatSessions: vi.fn(),
    hasAnyPendingChatTasks: vi.fn(),
  },
}));

vi.mock("@multica/core/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/chat")>();
  return {
    ...actual,
    useChatStore: actual.createChatStore({
      storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    }),
  };
});

const WORKSPACE: Workspace = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Acme",
  slug: "acme",
  description: null,
  context: null,
  settings: {},
  repos: [],
  issue_prefix: "ACM",
  avatar_url: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

describe("SidebarChatLauncher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navState.pathname = "/acme/issues";
    useChatStore.setState({ isOpen: false, floatingChatEnabled: true });
    vi.mocked(api.listChatSessions).mockResolvedValue([]);
    vi.mocked(api.hasAnyPendingChatTasks).mockResolvedValue({ has_pending: false });
  });

  it("renders nothing and issues zero chat HTTP calls in /account scope (activeWorkspace=false)", () => {
    const client = createClient();
    const { container } = renderWithI18n(
      <QueryClientProvider client={client}>
        <SidebarChatLauncher workspace={WORKSPACE} activeWorkspace={false} />
      </QueryClientProvider>,
    );

    expect(container).toBeEmptyDOMElement();
    expect(api.listChatSessions).not.toHaveBeenCalled();
    expect(api.hasAnyPendingChatTasks).not.toHaveBeenCalled();
  });

  it("renders nothing when floatingChatEnabled is false or on the dedicated chat route", () => {
    const client = createClient();
    useChatStore.setState({ floatingChatEnabled: false });
    const view = renderWithI18n(
      <QueryClientProvider client={client}>
        <SidebarChatLauncher workspace={WORKSPACE} activeWorkspace />
      </QueryClientProvider>,
    );
    expect(view.container).toBeEmptyDOMElement();

    useChatStore.setState({ floatingChatEnabled: true });
    navState.pathname = "/acme/chat";
    view.rerender(
      <QueryClientProvider client={client}>
        <SidebarChatLauncher workspace={WORKSPACE} activeWorkspace />
      </QueryClientProvider>,
    );
    expect(view.container).toBeEmptyDOMElement();
    expect(api.listChatSessions).not.toHaveBeenCalled();
    expect(api.hasAnyPendingChatTasks).not.toHaveBeenCalled();
  });

  it("toggles floating chat, exposes dialog ARIA attributes, and invokes onBeforeOpen only when opening", () => {
    const client = createClient();
    const onBeforeOpen = vi.fn();

    renderWithI18n(
      <QueryClientProvider client={client}>
        <SidebarChatLauncher
          workspace={WORKSPACE}
          activeWorkspace
          onBeforeOpen={onBeforeOpen}
        />
      </QueryClientProvider>,
    );

    const btn = screen.getByRole("button", { name: "Ask Multica" });
    expect(btn).toHaveAttribute("data-chat-launcher", "");
    expect(btn).toHaveAttribute("aria-haspopup", "dialog");
    expect(btn).toHaveAttribute("aria-controls", "floating-chat-window");
    expect(btn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(btn);
    expect(onBeforeOpen).toHaveBeenCalledOnce();
    expect(useChatStore.getState().isOpen).toBe(true);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(btn).toHaveAttribute("data-active", "true");

    fireEvent.click(btn);
    expect(onBeforeOpen).toHaveBeenCalledOnce();
    expect(useChatStore.getState().isOpen).toBe(false);
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });
});
