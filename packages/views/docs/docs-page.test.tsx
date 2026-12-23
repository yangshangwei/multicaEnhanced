import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, setApiInstance } from "@multica/core/api";
import type { DocsManifest, DocsPage as DocsPageData, DocsSearchIndex } from "@multica/core/docs";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import enCommon from "../locales/en/common.json";
import enDocs from "../locales/en/docs.json";
import enEditor from "../locales/en/editor.json";
import enUi from "../locales/en/ui.json";
import { DocsPage } from "./docs-page";

vi.mock("../editor/mermaid-diagram", () => ({
  MERMAID_SKELETON_HEIGHT_PX: 280,
  reservedMermaidHeightPx: () => 280,
  MermaidDiagram: ({ chart }: { chart: string }) => <div data-testid="docs-mermaid">{chart}</div>,
}));

const TEST_RESOURCES = {
  en: {
    common: enCommon,
    docs: enDocs,
    editor: enEditor,
    ui: enUi,
  },
};

const MANIFEST: DocsManifest = {
  title: "Multica 文档",
  groups: [
    {
      label: "部署与运维",
      items: [
        { slug: "environment-variables", title: "环境变量", description: "服务端与守护进程配置" },
        { slug: "daemon-runtimes", title: "守护进程与运行时", description: "运行时配置说明" },
      ],
    },
  ],
  assets: [],
  serverVersion: "0.4.37",
};

const PAGES: Record<string, DocsPageData> = {
  "environment-variables": {
    slug: "environment-variables",
    title: "环境变量",
    description: "服务端与守护进程配置",
    body: "导语说明。\n\n## API 与数据库\n\n配置 `JWT_SECRET` 与 `DATABASE_URL`。",
    toc: [{ depth: 2, title: "API 与数据库", id: "api-与数据库" }],
  },
  "daemon-runtimes": {
    slug: "daemon-runtimes",
    title: "守护进程与运行时",
    description: "运行时配置说明",
    body: "导语。\n\n## 自定义运行时配置\n\n设置 `MULTICA_AGENT_TEMP_BASE`。",
    toc: [{ depth: 2, title: "自定义运行时配置", id: "自定义运行时配置" }],
  },
};

const SEARCH_INDEX: DocsSearchIndex = {
  entries: [
    {
      slug: "environment-variables",
      group: "部署与运维",
      title: "环境变量",
      description: "服务端与守护进程配置",
      section: null,
      anchor: null,
      depth: 1,
      content: "导语说明。",
    },
    {
      slug: "environment-variables",
      group: "部署与运维",
      title: "环境变量",
      section: "API 与数据库",
      anchor: "api-与数据库",
      depth: 2,
      content: "配置 JWT_SECRET 与 DATABASE_URL。",
    },
    {
      slug: "daemon-runtimes",
      group: "部署与运维",
      title: "守护进程与运行时",
      description: "运行时配置说明",
      section: null,
      anchor: null,
      depth: 1,
      content: "导语。",
    },
    {
      slug: "daemon-runtimes",
      group: "部署与运维",
      title: "守护进程与运行时",
      section: "自定义运行时配置",
      anchor: "自定义运行时配置",
      depth: 2,
      content: "设置 MULTICA_AGENT_TEMP_BASE。",
    },
  ],
};

let client: QueryClient;
let apiClient: ApiClient;
let navigation: NavigationAdapter;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  apiClient = new ApiClient("https://api.example.test");
  vi.spyOn(apiClient, "getDocsManifest").mockResolvedValue(MANIFEST);
  vi.spyOn(apiClient, "getDocsPage").mockImplementation(async (slug) => {
    const found = PAGES[slug];
    if (!found) throw new ApiError("Not found", 404, "Not Found");
    return found;
  });
  vi.spyOn(apiClient, "getDocsSearchIndex").mockResolvedValue(SEARCH_INDEX);
  setApiInstance(apiClient);
  navigation = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/docs",
    searchParams: new URLSearchParams(),
    hash: "",
    navigationKey: 1,
    getShareableUrl: (p) => `https://app.example.test${p}`,
  };
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  client.clear();
  vi.restoreAllMocks();
});

function renderDocsPage(slug?: string, workspaceSlug: string | null = "acme") {
  return render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <QueryClientProvider client={client}>
        <WorkspaceSlugProvider slug={workspaceSlug}>
          <NavigationProvider value={navigation}>
            <DocsPage slug={slug} />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
}

describe("DocsPage search and anchor scrolling", () => {
  it("opens search dialog from sidebar trigger, searches section content, and navigates with anchor", async () => {
    const user = userEvent.setup();
    renderDocsPage();

    const [sidebarTrigger] = await screen.findAllByRole("button", {
      name: enDocs.search.trigger,
    });
    await user.click(sidebarTrigger!);

    const input = await screen.findByPlaceholderText(enDocs.search.placeholder);
    await user.type(input, "JWT_SECRET");

    const resultOption = await screen.findByRole("option", { name: /API 与数据库/ });
    expect(resultOption).toHaveTextContent("环境变量");
    await user.click(resultOption);

    expect(navigation.push).toHaveBeenCalledWith(
      "/acme/docs/environment-variables#api-%E4%B8%8E%E6%95%B0%E6%8D%AE%E5%BA%93",
    );
  });

  it("opens search with `/` shortcut and lists current page sections before typing", async () => {
    navigation.pathname = "/acme/docs/daemon-runtimes";
    renderDocsPage("daemon-runtimes");

    await screen.findByRole("heading", { level: 2, name: "自定义运行时配置" });
    fireEvent.keyDown(window, { key: "/" });

    expect(await screen.findByText(enDocs.search.current_page_sections)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "自定义运行时配置" })).toBeInTheDocument();
  });

  it("keeps article navigation inside the account route without workspace context", async () => {
    const user = userEvent.setup();
    navigation.pathname = "/account";
    renderDocsPage(undefined, null);

    const [docsNavigationLink] = await screen.findAllByRole("link", { name: "环境变量" });
    await user.click(docsNavigationLink!);

    expect(navigation.push).toHaveBeenCalledWith(
      "/account?view=current&help=docs&page=environment-variables",
    );
  });

  it("prefills and clears `?q=` from URL query parameter", async () => {
    navigation.searchParams = new URLSearchParams("q=MULTICA_AGENT_TEMP_BASE");
    renderDocsPage();

    const input = await screen.findByPlaceholderText(enDocs.search.placeholder);
    expect(input).toHaveValue("MULTICA_AGENT_TEMP_BASE");
    expect(await screen.findByRole("option", { name: /自定义运行时配置/ })).toBeInTheDocument();
    expect(navigation.replace).toHaveBeenCalledWith("/acme/docs", { preserveView: true });
  });

  it("falls back to manifest title search when server returns 404 for search-index", async () => {
    vi.spyOn(apiClient, "getDocsSearchIndex").mockRejectedValue(
      new ApiError("Not found", 404, "Not Found"),
    );
    const user = userEvent.setup();
    renderDocsPage();

    const [sidebarTrigger] = await screen.findAllByRole("button", {
      name: enDocs.search.trigger,
    });
    await user.click(sidebarTrigger!);

    expect(await screen.findByText(enDocs.search.title_only_fallback)).toBeInTheDocument();
    const input = screen.getByPlaceholderText(enDocs.search.placeholder);
    await user.type(input, "环境变量");

    expect(await screen.findByRole("option", { name: /环境变量/ })).toBeInTheDocument();
  });

  it("scrolls the main reader container to a percent-encoded Unicode heading anchor", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.tagName === "H2") {
        return new DOMRect(0, 480, 600, 32);
      }
      if (this.tagName === "MAIN") {
        return new DOMRect(0, 48, 800, 600);
      }
      return new DOMRect(0, 0, 0, 0);
    });

    navigation.pathname = "/acme/docs/daemon-runtimes";
    navigation.hash = `#${encodeURIComponent("自定义运行时配置")}`;

    const { container } = renderDocsPage("daemon-runtimes");
    await screen.findByRole("heading", { level: 2, name: "自定义运行时配置" });

    const main = container.querySelector("main")!;
    await waitFor(() => {
      expect(main.scrollTop).toBe(432);
    });
  });
});
