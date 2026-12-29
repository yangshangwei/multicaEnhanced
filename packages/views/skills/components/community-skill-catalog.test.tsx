import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import type {
  Agent,
  CommunitySkillCatalog as CommunitySkillCatalogData,
  CommunitySkillDetail,
  SkillSummary,
} from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";

const mocks = vi.hoisted(() => ({
  listCommunitySkillCatalog: vi.fn(),
  getCommunitySkillDetail: vi.fn(),
  listAgents: vi.fn(),
  createSkill: vi.fn(),
  importSkill: vi.fn(),
  addAgentSkills: vi.fn(),
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: mocks,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { CommunitySkillCatalog } from "./community-skill-catalog";

const WORKSPACE_ID = "ws-community-1";

const MOCK_CATALOG: CommunitySkillCatalogData = {
  version: 1,
  categories: [
    { id: "behavior", label: { zh: "行为约束与防走偏", en: "Behavior & Guardrails" } },
    { id: "engineering", label: { zh: "工程流与编码", en: "Engineering Workflows" } },
  ],
  repos: [
    {
      id: "backnotprop-pstack",
      owner: "backnotprop",
      repo: "pstack",
      full_name: "backnotprop/pstack",
      url: "https://github.com/backnotprop/pstack",
      category: "engineering",
      mode: "embedded",
      license: "MIT",
      stars_label: "9.2k",
      commit: "8b6f0a1f7f",
      default_branch: "main",
      summary: { zh: "土豆姐工程工作流", en: "Poteto engineering workflow" },
      skills: [
        {
          slug: "unslop",
          name: { zh: "代码去水化 (unslop)", en: "unslop" },
          summary: { zh: "清除冗余防御代码", en: "Strip unnecessary bloat" },
          use_cases: { zh: ["PR 瘦身"], en: ["PR cleanup"] },
          usage_steps: { zh: ["导入并分配"], en: ["Import and assign"] },
          recommended_roles: ["engineering"],
          github_url: "https://github.com/backnotprop/pstack/tree/main/skills/unslop",
          upstream_path: "skills/unslop",
          embedded_dir: "embedded/backnotprop-pstack/unslop",
        },
      ],
    },
  ],
};

const MOCK_DETAIL: CommunitySkillDetail = {
  repo: MOCK_CATALOG.repos[0]!,
  skill: MOCK_CATALOG.repos[0]!.skills[0]!,
  content: "---\nname: unslop\n---\n# Unslop\n",
  license_text: "MIT License",
  files: [
    { path: "LICENSE", content: "MIT License" },
    { path: "UPSTREAM.json", content: '{"repo":"backnotprop/pstack"}' },
  ],
};

const MOCK_AGENTS: Agent[] = [
  {
    id: "agent-1",
    workspace_id: WORKSPACE_ID,
    name: "Kepler",
    runtime_mode: "cloud",
    runtime_config: {},
    visibility: "workspace",
    status: "idle",
    max_concurrent_tasks: 1,
    owner_id: "user-1",
    avatar_url: null,
    description: "Engineer",
    instructions: "",
    custom_env: {},
    custom_args: [],
    mcp_config: {},
    skills: [],
    runtime_id: null,
    archived_at: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  } as unknown as Agent,
];

function renderCatalog(
  skills: SkillSummary[] = [],
  options?: { onManualImport?: (trigger: HTMLButtonElement) => void },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const navigation: NavigationAdapter = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/marketplace",
    searchParams: new URLSearchParams("type=skills"),
    hash: "",
    getShareableUrl: (path) => path,
  };
  return renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <NavigationProvider value={navigation}>
        <WorkspaceSlugProvider slug="acme">
          <CommunitySkillCatalog
            workspaceId={WORKSPACE_ID}
            active
            search=""
            onClearSearch={vi.fn()}
            skills={skills}
            onManualImport={options?.onManualImport}
          />
        </WorkspaceSlugProvider>
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

function mockPointerCapture(element: HTMLElement) {
  const captured = new Set<number>();
  Object.assign(element, {
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  });
  return captured;
}

describe("CommunitySkillCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCommunitySkillCatalog.mockResolvedValue(MOCK_CATALOG);
    mocks.getCommunitySkillDetail.mockResolvedValue(MOCK_DETAIL);
    mocks.listAgents.mockResolvedValue(MOCK_AGENTS);
    mocks.createSkill.mockResolvedValue({
      id: "created-skill-1",
      workspace_id: WORKSPACE_ID,
      name: "unslop",
    });
    mocks.addAgentSkills.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it("resizes the drawer from its left edge without losing source or agent selection", async () => {
    const user = userEvent.setup();
    renderCatalog();
    await user.click(await screen.findByText("backnotprop/pstack"));
    const drawer = screen.getByRole("dialog");
    const handle = screen.getByRole("separator", { name: /Resize details drawer/i });
    mockPointerCapture(handle);
    expect(drawer.style.width).toBe("768px");
    expect(drawer.style.maxWidth).toBe("100vw");

    await user.click(await screen.findByRole("button", { name: "Kepler" }));
    const sourceTab = screen.getByRole("tab", { name: /SKILL.md Source/i });
    await user.click(sourceTab);

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(drawer.style.width).toBe("968px");
    expect(sourceTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Kepler" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("dialog")).toBe(drawer);

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(drawer.style.width).toBe("936px");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(drawer.style.width).toBe("480px");
    fireEvent.keyDown(handle, { key: "End" });
    expect(handle).toHaveAttribute("aria-valuenow", String(window.innerWidth - 32));
    fireEvent.doubleClick(handle);
    expect(drawer.style.width).toBe("768px");

    fireEvent.pointerDown(handle, { pointerId: 2, button: 0, clientX: 500 });
    fireEvent.pointerCancel(handle, { pointerId: 2 });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 300 });
    expect(drawer.style.width).toBe("768px");
    expect(drawer).toHaveAttribute("data-resizing", "false");
  });

  it("keeps a resized width within the viewport and releases a drag when the drawer closes", async () => {
    const viewportDescriptor = Object.getOwnPropertyDescriptor(window, "innerWidth")!;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    try {
      const user = userEvent.setup();
      renderCatalog();
      await user.click(await screen.findByText("backnotprop/pstack"));
      const drawer = screen.getByRole("dialog");
      const handle = screen.getByRole("separator", { name: /Resize details drawer/i });
      const captured = mockPointerCapture(handle);
      fireEvent.keyDown(handle, { key: "End" });
      expect(drawer.style.width).toBe("1168px");

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 700 });
      fireEvent(window, new Event("resize"));
      expect(drawer.style.width).toBe("668px");
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
      fireEvent(window, new Event("resize"));
      expect(drawer.style.width).toBe("1168px");

      fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: 500 });
      expect(captured.has(3)).toBe(true);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(captured.size).toBe(0);
      await user.click(screen.getByText("backnotprop/pstack"));
      expect(screen.getByRole("dialog").style.width).toBe("1168px");
    } finally {
      Object.defineProperty(window, "innerWidth", viewportDescriptor);
    }
  });

  it("prefers online GitHub import with short timeout and assigns to selected agent", async () => {
    const user = userEvent.setup();
    mocks.importSkill.mockResolvedValue({
      id: "online-skill-1",
      workspace_id: WORKSPACE_ID,
      name: "unslop",
    });
    renderCatalog([]);

    const repoCard = await screen.findByText("backnotprop/pstack");
    await user.click(repoCard);

    expect(await screen.findByText("PR cleanup")).toBeTruthy();

    const agentChip = await screen.findByRole("button", { name: "Kepler" });
    await user.click(agentChip);

    const primaryBtn = screen.getByRole("button", { name: /Import & assign to 1 agents/i });
    await user.click(primaryBtn);

    await waitFor(() => {
      expect(mocks.importSkill).toHaveBeenCalledWith(
        {
          url: "https://github.com/backnotprop/pstack/tree/main/skills/unslop",
          on_conflict: "fail",
        },
        { timeoutMs: 4000 },
      );
      expect(mocks.createSkill).not.toHaveBeenCalled();
      expect(mocks.addAgentSkills).toHaveBeenCalledWith("agent-1", {
        skill_ids: ["online-skill-1"],
      });
    });
  });

  it("falls back to embedded offline copy when online GitHub import fails or times out", async () => {
    const user = userEvent.setup();
    mocks.importSkill.mockRejectedValue(new Error("Request timed out"));
    renderCatalog([]);

    await user.click(await screen.findByText("backnotprop/pstack"));
    await user.click(await screen.findByRole("button", { name: "Kepler" }));
    await user.click(screen.getByRole("button", { name: /Import & assign to 1 agents/i }));

    await waitFor(() => {
      expect(mocks.importSkill).toHaveBeenCalledTimes(1);
      expect(mocks.createSkill).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "unslop",
          content: MOCK_DETAIL.content,
          files: MOCK_DETAIL.files,
          config: expect.objectContaining({
            origin: expect.objectContaining({
              type: "github",
              source_url: MOCK_DETAIL.skill.github_url,
              commit: MOCK_DETAIL.repo.commit,
            }),
          }),
        }),
        { workspaceId: WORKSPACE_ID },
      );
      expect(mocks.addAgentSkills).toHaveBeenCalledWith("agent-1", {
        skill_ids: ["created-skill-1"],
      });
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/built-in offline copy/i),
        expect.anything(),
      );
    });
  });

  it("triggers manual online import callback from catalog toolbar", async () => {
    const user = userEvent.setup();
    const onManualImport = vi.fn();
    renderCatalog([], { onManualImport });

    const manualBtn = await screen.findByRole("button", { name: /Manual online import/i });
    await user.click(manualBtn);

    expect(onManualImport).toHaveBeenCalledTimes(1);
  });

  it("prompts reuse or rename when a workspace skill with the same slug exists", async () => {
    const user = userEvent.setup();
    const existingSkill: SkillSummary = {
      id: "existing-skill-99",
      workspace_id: WORKSPACE_ID,
      name: "unslop",
      description: "Existing local copy",
      config: {},
      created_by: "user-1",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    renderCatalog([existingSkill]);

    await user.click(await screen.findByText("backnotprop/pstack"));
    await user.click(await screen.findByRole("button", { name: "Kepler" }));
    await user.click(screen.getByRole("button", { name: /Assign to 1 selected agents/i }));

    expect(await screen.findByText(/Skill with the same name already exists/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Reuse existing & assign to 1 agents/i }));

    await waitFor(() => {
      expect(mocks.createSkill).not.toHaveBeenCalled();
      expect(mocks.addAgentSkills).toHaveBeenCalledWith("agent-1", {
        skill_ids: ["existing-skill-99"],
      });
    });
  });
});
