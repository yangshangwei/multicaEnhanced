import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithI18n } from "../test/i18n";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import type {
  KnowledgeCounts,
  KnowledgeDistillResult,
  KnowledgeDocument,
  KnowledgeFolder,
  KnowledgeTagCount,
} from "@multica/core/types";
import type { AccountKnowledgeDestination } from "@multica/core/paths";
import {
  KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
  useKnowledgeViewStore,
} from "@multica/core/knowledge";
import {
  buildKnowledgeFolderTree,
  findKnowledgeFolderNode,
  flattenKnowledgeFolderOptions,
  getKnowledgeFolderBreadcrumbs,
  DistillToKnowledgeDialog,
  KnowledgeMentionCard,
  KnowledgePage,
} from "./index";

const DOC_1_ID = "11111111-1111-4111-8111-111111111111";
const DOC_2_ID = "22222222-2222-4222-8222-222222222222";
const DRAFT_1_ID = "33333333-3333-4333-8333-333333333333";
const FOLDER_1_ID = "44444444-4444-4444-8444-444444444444";
const FOLDER_2_ID = "77777777-7777-4777-8777-777777777777";
const WS_1_ID = "55555555-5555-4555-8555-555555555555";
const CHAT_1_ID = "66666666-6666-4666-8666-666666666666";

const mockApi = vi.hoisted(() => ({
  listKnowledgeFolders: vi.fn(),
  createKnowledgeFolder: vi.fn(),
  updateKnowledgeFolder: vi.fn(),
  deleteKnowledgeFolder: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  getKnowledgeDocument: vi.fn(),
  createKnowledgeDocument: vi.fn(),
  updateKnowledgeDocument: vi.fn(),
  deleteKnowledgeDocument: vi.fn(),
  publishKnowledgeDraft: vi.fn(),
  mergeKnowledgeDraft: vi.fn(),
  listKnowledgeTags: vi.fn(),
  getKnowledgeCounts: vi.fn(),
  distillKnowledge: vi.fn(),
  listKnowledgeDistillationJobs: vi.fn(),
  retryKnowledgeDistillationJob: vi.fn(),
}));

const mockToast = vi.hoisted(() =>
  Object.assign(vi.fn<(...args: unknown[]) => string>(() => "toast-id"), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  }),
);

vi.mock("sonner", () => ({
  toast: mockToast,
}));

vi.mock("@multica/core/api", () => ({
  api: mockApi,
}));

vi.mock("../rich-content", () => ({
  RichContent: ({ content }: { content: string }) => (
    <div data-testid="rich-content">{content}</div>
  ),
}));

vi.mock("../editor/content-editor", () => ({
  ContentEditor: ({
    value,
    onUpdate,
    placeholder,
  }: {
    value?: string;
    onUpdate?: (markdown: string, baseMarkdown: string) => void;
    placeholder?: string;
  }) => (
    <textarea
      data-testid="mock-tiptap-editor"
      value={value ?? ""}
      placeholder={placeholder}
      onChange={(e) => onUpdate?.(e.target.value, value ?? "")}
    />
  ),
}));

function makeFolder(overrides: Partial<KnowledgeFolder> = {}): KnowledgeFolder {
  return {
    id: FOLDER_1_ID,
    parent_id: null,
    name: "Database",
    description: "PostgreSQL migrations and query optimization playbooks",
    document_count: 1,
    position: 0,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: DOC_1_ID,
    folder_id: FOLDER_1_ID,
    title: "Postgres Index Checklist",
    summary: "Always create indexes concurrently in migrations",
    content: "# Index Checklist\n\nUse CONCURRENTLY.",
    tags: ["postgres", "migrations"],
    status: "active",
    origin: "manual",
    source_type: "manual",
    source_workspace_id: null,
    source_ref_id: null,
    source_title: "",
    suggested_action: "create",
    suggested_target_doc_id: null,
    distillation_reason: "",
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-21T10:00:00Z",
    published_at: "2026-12-20T10:00:00Z",
    ...overrides,
  };
}

function makeAdapter(
  overrides: Partial<NavigationAdapter> = {},
): NavigationAdapter {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/account",
    searchParams: new URLSearchParams("view=knowledge"),
    hash: "",
    getShareableUrl: (p) => p,
    ...overrides,
  };
}

function makeDestination(
  overrides: Partial<AccountKnowledgeDestination> = {},
): AccountKnowledgeDestination {
  return {
    view: "knowledge",
    issueId: null,
    commentId: null,
    knowledgeTab: "all",
    knowledgeDocId: null,
    knowledgeFolderId: null,
    knowledgeTag: null,
    ...overrides,
  };
}

function renderWithProviders(ui: React.ReactElement, adapter = makeAdapter()) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return {
    qc,
    adapter,
    ...renderWithI18n(
      <QueryClientProvider client={qc}>
        <NavigationProvider value={adapter}>{ui}</NavigationProvider>
      </QueryClientProvider>,
    ),
  };
}

describe("folder-tree helpers", () => {
  it("builds nested folder trees, resolves breadcrumbs, and breaks cycles safely", () => {
    const folders: KnowledgeFolder[] = [
      makeFolder({ id: "f-root", parent_id: null, name: "Engineering", position: 0 }),
      makeFolder({ id: "f-child", parent_id: "f-root", name: "Runbooks", position: 0 }),
      makeFolder({ id: "f-cycle-a", parent_id: "f-cycle-b", name: "Cycle A", position: 1 }),
      makeFolder({ id: "f-cycle-b", parent_id: "f-cycle-a", name: "Cycle B", position: 2 }),
    ];
    const tree = buildKnowledgeFolderTree(folders);
    const flat = flattenKnowledgeFolderOptions(tree);
    expect(flat.map((item) => item.label)).toEqual([
      "Engineering",
      "Engineering / Runbooks",
      "Cycle A",
      "Cycle B",
    ]);
    expect(findKnowledgeFolderNode(tree, "f-child")?.depth).toBe(2);
    expect(
      getKnowledgeFolderBreadcrumbs(tree, "f-child").map((n) => n.folder.name),
    ).toEqual(["Engineering", "Runbooks"]);
  });
});

describe("KnowledgePage", () => {
  const rootFolder = makeFolder();
  const activeDoc = makeDoc();
  const mergeDraftDoc = makeDoc({
    id: DRAFT_1_ID,
    folder_id: null,
    title: "Avoid Foreign Keys in Migrations",
    summary: "Enforce referential cleanup in Go transactions",
    content: "## Rule\n\nNever add SQL foreign keys.",
    tags: ["migrations"],
    status: "draft",
    origin: "distill_auto",
    source_type: "code_review",
    source_workspace_id: WS_1_ID,
    source_ref_id: CHAT_1_ID,
    source_title: "PR #42",
    suggested_action: "merge",
    suggested_target_doc_id: DOC_1_ID,
    distillation_reason: "Recurring migration rule from code review feedback",
    published_at: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useKnowledgeViewStore.setState({
      viewMode: "grid",
      collapsedFolders: {},
      treeSidebarWidth: KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
      treeSidebarCollapsed: false,
      introCollapsed: false,
      openDocTabsByKb: {},
    });
    const counts: KnowledgeCounts = { active: 1, draft: 1, archived: 0 };
    const tags: KnowledgeTagCount[] = [
      { tag: "postgres", count: 1 },
      { tag: "migrations", count: 1 },
    ];

    mockApi.listKnowledgeFolders.mockResolvedValue([rootFolder]);
    mockApi.createKnowledgeFolder.mockImplementation(async (input) =>
      makeFolder({
        id: FOLDER_2_ID,
        parent_id: input.parent_id ?? null,
        name: input.name,
        description: input.description ?? "",
        document_count: 0,
      }),
    );
    mockApi.updateKnowledgeFolder.mockImplementation(async (id, input) =>
      makeFolder({
        id,
        name: input.name ?? rootFolder.name,
        description: input.description ?? rootFolder.description,
      }),
    );
    mockApi.deleteKnowledgeFolder.mockResolvedValue(undefined);
    mockApi.getKnowledgeCounts.mockResolvedValue(counts);
    mockApi.listKnowledgeTags.mockResolvedValue(tags);
    mockApi.listKnowledgeDocuments.mockImplementation(
      async (params?: { status?: string; folder_id?: string }) => {
        if (params?.status === "draft") {
          return [mergeDraftDoc];
        }
        if (params?.status === "archived") {
          return [];
        }
        if (params?.folder_id === "unfiled") {
          return [];
        }
        return [activeDoc];
      },
    );
    mockApi.getKnowledgeDocument.mockImplementation(async (id: string) => {
      if (id === DRAFT_1_ID) return mergeDraftDoc;
      return activeDoc;
    });
    mockApi.createKnowledgeDocument.mockResolvedValue(
      makeDoc({ id: DOC_2_ID, title: "Untitled note" }),
    );
    mockApi.updateKnowledgeDocument.mockImplementation(async (id, input) =>
      makeDoc({
        id,
        title: input.title ?? activeDoc.title,
      }),
    );
    mockApi.deleteKnowledgeDocument.mockResolvedValue(undefined);
    mockApi.publishKnowledgeDraft.mockResolvedValue({
      ...mergeDraftDoc,
      status: "active",
    });
    mockApi.mergeKnowledgeDraft.mockResolvedValue({
      ...activeDoc,
      content: `${activeDoc.content}\n\n---\n\n${mergeDraftDoc.content}`,
    });
  });

  it("renders single-shell workbench with collapsible AI-Native intro hero, toggles grid/list, opens Tiptap editor + Source toggle, and pushes navigation history", async () => {
    const { adapter } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
    );

    // Top-level All notes gallery shows concise header summary and the collapsible AI-Native intro guide.
    expect(await screen.findByText(/1 knowledge base · 1 note/)).toBeInTheDocument();
    const hero = screen.getByTestId("knowledge-intro-hero");
    expect(within(hero).getByText("Build an AI-Native")).toBeInTheDocument();
    expect(within(hero).getByText("Multi-source capture")).toBeInTheDocument();
    expect(within(hero).getByText("Review & structure")).toBeInTheDocument();
    expect(within(hero).getByText("Cross-workspace agent use")).toBeInTheDocument();

    // Collapse and expand the intro guide via persisted store preference.
    fireEvent.click(within(hero).getByRole("button", { name: "Collapse guide" }));
    expect(useKnowledgeViewStore.getState().introCollapsed).toBe(true);
    const collapsedHero = screen.getByTestId("knowledge-intro-hero-collapsed");
    fireEvent.click(within(collapsedHero).getByRole("button", { name: "Expand guide" }));
    expect(useKnowledgeViewStore.getState().introCollapsed).toBe(false);
    expect(screen.getByTestId("knowledge-intro-hero")).toBeInTheDocument();

    const main = screen.getByTestId("knowledge-content-pane");

    // Slot 1 is always the dashed Create knowledge base card.
    const galleryItems = within(main).getAllByRole("listitem");
    expect(
      within(galleryItems[0]!).getByRole("button", { name: "Create knowledge base" }),
    ).toBeInTheDocument();
    expect(
      within(galleryItems[1]!).getByRole("button", { name: "Database" }),
    ).toBeInTheDocument();
    expect(
      within(main).getByText("PostgreSQL migrations and query optimization playbooks"),
    ).toBeInTheDocument();

    // Footer stays clean with no link-workspace button.
    expect(screen.queryByText(/link workspace|关联工作区/i)).not.toBeInTheDocument();

    // Toggle to list view and verify list-view create entry exists.
    const listButton = screen.getByRole("button", { name: "List view" });
    const gridButton = screen.getByRole("button", { name: "Grid view" });
    expect(gridButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(listButton);
    expect(listButton).toHaveAttribute("aria-pressed", "true");
    expect(within(main).getByRole("button", { name: "Create knowledge base" })).toBeInTheDocument();
    fireEvent.click(gridButton);

    // Single-click on folder title navigates immediately (0ms delay) via push history.
    fireEvent.click(within(galleryItems[1]!).getByRole("button", { name: "Database" }));
    expect(adapter.push).toHaveBeenCalledWith(
      expect.stringContaining(`folder=${FOLDER_1_ID}`),
    );

    // Persistent sidebar directory tree shows the note and clicking opens unified Tiptap editor.
    const tree = await screen.findByRole("tree");
    expect(within(tree).getByText("Postgres Index Checklist")).toBeInTheDocument();

    fireEvent.click(
      within(tree).getByRole("button", { name: "Postgres Index Checklist" }),
    );
    const tiptapEditor = await screen.findByTestId("mock-tiptap-editor");
    expect(tiptapEditor).toHaveValue("# Index Checklist\n\nUse CONCURRENTLY.");
    expect(
      screen.getByRole("tab", { name: "Postgres Index Checklist" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tree")).toBeInTheDocument();

    // Cmd+Shift+M switches to raw Markdown source mode and back cleanly.
    fireEvent.keyDown(window, { key: "m", metaKey: true, shiftKey: true });
    expect(screen.queryByTestId("mock-tiptap-editor")).not.toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(
        "Write Markdown notes, checklists, or lessons learned...",
      ),
    ).toHaveValue("# Index Checklist\n\nUse CONCURRENTLY.");
    fireEvent.keyDown(window, { key: "m", metaKey: true, shiftKey: true });
    expect(await screen.findByTestId("mock-tiptap-editor")).toBeInTheDocument();

    // Creating a note via "+ Add knowledge" -> "New Markdown note" pre-assigns the folder_id.
    fireEvent.click(screen.getByRole("button", { name: "Add knowledge" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "New Markdown note" }),
    );
    await waitFor(() => {
      expect(mockApi.createKnowledgeDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          folder_id: FOLDER_1_ID,
        }),
      );
    });
  });

  it("supports directory tree search, multi-document tab switching/closing, and persisted sidebar resize", async () => {
    const childFolder = makeFolder({
      id: FOLDER_2_ID,
      parent_id: FOLDER_1_ID,
      name: "Runbooks",
      description: "",
      document_count: 1,
    });
    const nestedDoc = makeDoc({
      id: DOC_2_ID,
      folder_id: FOLDER_2_ID,
      title: "Failover Playbook",
      summary: "Zero-downtime primary promotion",
      content: "# Failover\n\nPromote standby safely.",
      tags: ["ops"],
    });
    mockApi.listKnowledgeFolders.mockResolvedValue([rootFolder, childFolder]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([activeDoc, nestedDoc]);
    mockApi.getKnowledgeDocument.mockImplementation(async (id: string) =>
      id === DOC_2_ID ? nestedDoc : activeDoc,
    );

    renderWithProviders(
      <KnowledgePage destination={makeDestination({ knowledgeFolderId: FOLDER_1_ID })} />,
    );

    const tree = await screen.findByRole("tree");
    expect(within(tree).getByText("Postgres Index Checklist")).toBeInTheDocument();
    expect(within(tree).getByText("Runbooks")).toBeInTheDocument();
    expect(within(tree).getByText("Failover Playbook")).toBeInTheDocument();

    // Open both notes to verify multi-document tabs inside the single 48px header.
    fireEvent.click(within(tree).getByRole("button", { name: "Postgres Index Checklist" }));
    expect(await screen.findByRole("tab", { name: "Postgres Index Checklist" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(within(tree).getByRole("button", { name: "Failover Playbook" }));
    expect(await screen.findByRole("tab", { name: "Failover Playbook" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Postgres Index Checklist" })).toHaveAttribute(
      "aria-selected",
      "false",
    );

    // Closing the active tab falls back to the remaining open tab.
    fireEvent.click(screen.getByRole("button", { name: "Close Failover Playbook" }));
    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: "Failover Playbook" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: "Postgres Index Checklist" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Closing the last tab returns to the folder overview pane.
    fireEvent.click(screen.getByRole("button", { name: "Close Postgres Index Checklist" }));
    expect(
      await within(screen.getByTestId("knowledge-content-pane")).findByRole("heading", { name: "Runbooks" }),
    ).toBeInTheDocument();

    // Search filters the tree in real time.
    const searchInput = screen.getByRole("searchbox", {
      name: "Search knowledge base...",
    });
    fireEvent.change(searchInput, { target: { value: "Failover" } });
    expect(within(tree).getByText("Runbooks")).toBeInTheDocument();
    expect(within(tree).queryByText("Postgres Index Checklist")).not.toBeInTheDocument();

    // Clearing search restores all nodes.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(within(tree).getByText("Postgres Index Checklist")).toBeInTheDocument();

    // Dragging the resize separator updates sidebar width and persists in store.
    const separator = screen.getByRole("separator", {
      name: "Resize directory tree width",
    });
    const sidebar = screen.getByTestId("knowledge-tree-sidebar");
    expect(sidebar).toHaveStyle({ width: `${KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH}px` });

    fireEvent.pointerDown(separator, { button: 0, clientX: 286 });
    fireEvent.pointerMove(window, { clientX: 360 });
    fireEvent.pointerUp(window);

    expect(useKnowledgeViewStore.getState().treeSidebarWidth).toBe(360);
    expect(sidebar).toHaveStyle({ width: "360px" });
  });

  it("shows compact empty onboarding and dashed create card with 0 folders and supports editing folder summary", async () => {
    mockApi.listKnowledgeFolders.mockResolvedValue([]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([]);
    mockApi.getKnowledgeCounts.mockResolvedValue({ active: 0, draft: 0, archived: 0 });

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    expect(await screen.findByText(/Build an AI-Native/)).toBeInTheDocument();

    const createCard = await screen.findByRole("button", {
      name: "Create knowledge base",
    });
    fireEvent.click(createCard);

    const nameInput = await screen.findByLabelText(/Knowledge base name/);
    const summaryInput = screen.getByLabelText("Summary");
    fireEvent.change(nameInput, { target: { value: "  AI Architecture  " } });
    fireEvent.change(summaryInput, {
      target: { value: "  Agent runbooks and design decisions  " },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(mockApi.createKnowledgeFolder).toHaveBeenCalledWith({
        parent_id: null,
        name: "AI Architecture",
        description: "Agent runbooks and design decisions",
      });
    });
  });

  it("filters by knowledge kind and navigates to pending drafts from the intro hero shortcuts", async () => {
    const { adapter } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
    );

    const hero = await screen.findByTestId("knowledge-intro-hero");

    // Clicking the pending drafts CTA jumps straight to the Drafts tab.
    fireEvent.click(
      within(hero).getByRole("button", { name: "Review 1 pending draft" }),
    );
    expect(adapter.push).toHaveBeenCalledWith(
      expect.stringContaining("tab=drafts"),
    );

    // Reset back to All notes and click a Kind shortcut chip inside the hero.
    fireEvent.click(screen.getByRole("button", { name: /All notes/ }));
    const reopenedHero = await screen.findByTestId("knowledge-intro-hero");
    fireEvent.click(within(reopenedHero).getByRole("button", { name: /Spec card/ }));

    await waitFor(() => {
      expect(mockApi.listKnowledgeDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ status: "active", kind: "card" }),
        expect.anything(),
      );
    });
  });

  it("displays the unfiled note count beside Unfiled in the sidebar", async () => {
    const unfiledDoc = makeDoc({
      id: DOC_2_ID,
      folder_id: null,
      title: "Standalone Scratchpad",
    });
    mockApi.listKnowledgeFolders.mockResolvedValue([
      makeFolder({ id: FOLDER_1_ID, document_count: 4 }),
    ]);
    mockApi.getKnowledgeCounts.mockResolvedValue({
      active: 5,
      draft: 0,
      archived: 1,
    });
    mockApi.listKnowledgeDocuments.mockResolvedValue([activeDoc, unfiledDoc]);

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    const sidebar = screen.getByTestId("knowledge-tree-sidebar");
    const unfiledBtn = await within(sidebar).findByRole("button", {
      name: /Unfiled/,
    });
    await waitFor(() => {
      expect(within(unfiledBtn).getByText("1")).toBeInTheDocument();
    });
  });

  it("allows editing an existing folder's name and description from the folder header", async () => {
    renderWithProviders(
      <KnowledgePage destination={makeDestination({ knowledgeFolderId: FOLDER_1_ID })} />,
    );

    const main = screen.getByTestId("knowledge-content-pane");
    const editBtn = await within(main).findByRole("button", { name: "Rename" });
    fireEvent.click(editBtn);

    const nameInput = await screen.findByLabelText(/Folder name/);
    const summaryInput = screen.getByLabelText("Summary");
    expect(summaryInput).toHaveValue(
      "PostgreSQL migrations and query optimization playbooks",
    );

    fireEvent.change(nameInput, { target: { value: "Database Engineering" } });
    fireEvent.change(summaryInput, {
      target: { value: "Updated Postgres indexing and migration rules" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(mockApi.updateKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID, {
        name: "Database Engineering",
        description: "Updated Postgres indexing and migration rules",
      });
    });
  });

  it("supports double-click inline rename without navigating, with Enter, Esc, blur, IME, and empty-input guards", async () => {
    const { adapter } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
    );

    const main = screen.getByTestId("knowledge-content-pane");
    const titleBtn = await within(main).findByRole("button", { name: "Database" });

    // Double-click enters inline rename without triggering navigation.
    fireEvent.doubleClick(titleBtn);
    expect(adapter.push).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", { name: "Rename Database" });
    expect(input).toHaveFocus();

    // Clicking inside the inline input region must not navigate.
    fireEvent.click(input);
    expect(adapter.push).not.toHaveBeenCalled();

    // IME Enter composition must not submit prematurely.
    fireEvent.change(input, { target: { value: "Database Core" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Escape cancels and reverts without calling API.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Rename Database" })).not.toBeInTheDocument();

    // Empty / whitespace-only commit reverts without calling API.
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input2 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input2, { target: { value: "   " } });
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Non-IME Enter commits rename via API.
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input3 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input3, { target: { value: "Core Databases" } });
    fireEvent.keyDown(input3, { key: "Enter" });
    await waitFor(() => {
      expect(mockApi.updateKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID, {
        name: "Core Databases",
      });
    });

    // Blur commits rename via API.
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input4 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input4, { target: { value: "Data Platform" } });
    fireEvent.blur(input4);
    await waitFor(() => {
      expect(mockApi.updateKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID, {
        name: "Data Platform",
      });
    });

    // Unchanged trimmed value reverts without calling API.
    mockApi.updateKnowledgeFolder.mockClear();
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input5 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input5, { target: { value: "  Database  " } });
    fireEvent.keyDown(input5, { key: "Enter" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Confirm and cancel icon buttons work without triggering premature blur.
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input6 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input6, { target: { value: "Temp Name" } });
    const cancelBtn = screen.getByRole("button", { name: "Cancel rename" });
    fireEvent.blur(input6, { relatedTarget: cancelBtn });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();
    fireEvent.click(cancelBtn);
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input7 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input7, { target: { value: "Storage Engine" } });
    const confirmBtn = screen.getByRole("button", { name: "Save name" });
    fireEvent.mouseDown(confirmBtn);
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(mockApi.updateKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID, {
        name: "Storage Engine",
      });
    });

    // Failed rename mutation recovers cleanly and stays re-editable.
    mockApi.updateKnowledgeFolder.mockRejectedValueOnce(new Error("boom"));
    fireEvent.doubleClick(within(main).getByRole("button", { name: "Database" }));
    const input8 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input8, { target: { value: "Will Fail" } });
    fireEvent.keyDown(input8, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: "Rename Database" }),
      ).not.toBeInTheDocument();
    });
    expect(within(main).getByRole("button", { name: "Database" })).toBeInTheDocument();
  });

  it("retains inline rename input focus across asynchronous Chromium-style menu exit transitions", async () => {
    const exitControl: { finish: (() => void) | null } = { finish: null };
    const origGetAnimations = Element.prototype.getAnimations;
    Element.prototype.getAnimations = function (this: Element) {
      if (
        this.getAttribute("data-slot") === "dropdown-menu-content" &&
        this.hasAttribute("data-closed")
      ) {
        return [
          {
            finished: new Promise<void>((resolve) => {
              exitControl.finish = resolve;
            }),
          } as unknown as Animation,
        ];
      }
      return [];
    };

    try {
      renderWithProviders(<KnowledgePage destination={makeDestination()} />);
      const main = screen.getByTestId("knowledge-content-pane");
      const moreButton = await within(main).findByRole("button", {
        name: "More actions for Database",
      });
      fireEvent.click(moreButton);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

      const renameInput = await screen.findByRole("textbox", {
        name: "Rename Database",
      });
      // Transient blur during menu close must not cancel inline rename.
      fireEvent.blur(renameInput);
      expect(
        screen.getByRole("textbox", { name: "Rename Database" }),
      ).toBeInTheDocument();

      // Once menu exit animation completes, finalFocus hands focus to the input.
      exitControl.finish?.();
      await waitFor(() => {
        expect(
          screen.getByRole("textbox", { name: "Rename Database" }),
        ).toHaveFocus();
      });
    } finally {
      Element.prototype.getAnimations = origGetAnimations;
    }
  });

  it("supports top-right more menu for Rename, New subfolder, and Delete without opening the card", async () => {
    const { adapter } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
    );

    const main = screen.getByTestId("knowledge-content-pane");
    const moreButton = await within(main).findByRole("button", {
      name: "More actions for Database",
    });

    // 1. Menu -> Rename enters inline edit mode without navigating.
    fireEvent.click(moreButton);
    expect(adapter.push).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const renameInput = await screen.findByRole("textbox", {
      name: "Rename Database",
    });
    expect(renameInput).toHaveFocus();
    fireEvent.keyDown(renameInput, { key: "Escape" });

    // 2. Menu -> New subfolder opens create dialog with parent_id.
    fireEvent.click(
      within(main).getByRole("button", { name: "More actions for Database" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "New subfolder" }),
    );
    const subNameInput = await screen.findByLabelText(/Folder name/);
    fireEvent.change(subNameInput, { target: { value: "Indexing" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(mockApi.createKnowledgeFolder).toHaveBeenCalledWith({
        parent_id: FOLDER_1_ID,
        name: "Indexing",
        description: undefined,
      });
    });

    // 3. Menu -> Delete opens confirmation AlertDialog and deletes folder.
    fireEvent.click(
      within(main).getByRole("button", { name: "More actions for Database" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(
      await screen.findByText('Delete folder "Database"?'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await waitFor(() => {
      expect(mockApi.deleteKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID);
    });
  });

  it("renders unfiled active notes at top level and supports note dual-entry rename and delete", async () => {
    const unfiledNote = makeDoc({
      id: DOC_2_ID,
      folder_id: null,
      title: "Quick Scratchpad",
      summary: "Unfiled operational note",
    });
    mockApi.listKnowledgeDocuments.mockResolvedValue([activeDoc, unfiledNote]);
    mockApi.getKnowledgeCounts.mockResolvedValue({ active: 2, draft: 0, archived: 0 });

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    const main = screen.getByTestId("knowledge-content-pane");
    expect(
      await within(main).findByRole("heading", { name: /Unfiled/ }),
    ).toBeInTheDocument();
    expect(mockApi.listKnowledgeDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "active",
        folder_id: "unfiled",
        include_content: false,
      }),
      expect.anything(),
    );
    const noteTitleBtn = within(main).getByRole("button", {
      name: "Quick Scratchpad",
    });

    // Double-click inline rename on note card.
    fireEvent.doubleClick(noteTitleBtn);
    const noteInput = screen.getByRole("textbox", {
      name: "Rename Quick Scratchpad",
    });
    fireEvent.change(noteInput, { target: { value: "Release Scratchpad" } });
    fireEvent.keyDown(noteInput, { key: "Enter" });
    await waitFor(() => {
      expect(mockApi.updateKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID, {
        title: "Release Scratchpad",
      });
    });

    // Note card `...` -> Delete opens confirmation AlertDialog.
    fireEvent.click(
      within(main).getByRole("button", { name: "More actions for Quick Scratchpad" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("Delete this note?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(mockApi.deleteKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID);
    });
  });

  it("renders draft review bar with line-level merge diff preview, merge action, and persistent sidebar", async () => {
    const destination = makeDestination({
      knowledgeTab: "drafts",
      knowledgeDocId: DRAFT_1_ID,
    });

    renderWithProviders(<KnowledgePage destination={destination} />);

    // Deep-linked draft keeps the persistent sidebar tree visible.
    expect(screen.getByRole("tree")).toBeInTheDocument();
    expect(
      await screen.findByText("Pending distillation draft"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Recurring migration rule from code review feedback/),
    ).toBeInTheDocument();

    const compareButton = await screen.findByRole("button", {
      name: "Compare merge diff",
    });
    fireEvent.click(compareButton);
    const diffBox = await screen.findByTestId("knowledge-merge-diff");
    expect(diffBox).toHaveTextContent("Use CONCURRENTLY.");
    expect(diffBox).toHaveTextContent("Never add SQL foreign keys.");

    const mergeButton = screen.getByRole("button", {
      name: /Merge into "Postgres Index Checklist"/,
    });
    fireEvent.click(mergeButton);
    await waitFor(() => {
      expect(mockApi.mergeKnowledgeDraft).toHaveBeenCalledWith(
        DRAFT_1_ID,
        expect.objectContaining({
          target_document_id: DOC_1_ID,
          content: mergeDraftDoc.content,
          tags: mergeDraftDoc.tags,
        }),
      );
      const sentPayload = mockApi.mergeKnowledgeDraft.mock.calls[0]?.[1];
      expect(sentPayload).not.toHaveProperty("title");
    });
  });

  it("defers draft deletion for 5s when discarding and cancels deletion when Undo is clicked", async () => {
    vi.useFakeTimers();
    try {
      const { unmount } = renderWithProviders(
        <KnowledgePage
          destination={makeDestination({
            knowledgeTab: "drafts",
            knowledgeDocId: DRAFT_1_ID,
          })}
        />,
      );

      await vi.waitFor(() => {
        expect(screen.getByRole("button", { name: "Discard draft" })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
      // Must NOT immediately delete before the 5s undo window elapses.
      expect(mockApi.deleteKnowledgeDocument).not.toHaveBeenCalled();

      // Clicking Undo cancels the scheduled deletion.
      const undoAction = mockToast.mock.calls.at(-1)?.[1] as
        | { action?: { label: string; onClick: () => void } }
        | undefined;
      expect(undoAction?.action?.label).toBe("Undo");
      undoAction?.action?.onClick();

      await vi.advanceTimersByTimeAsync(5000);
      expect(mockApi.deleteKnowledgeDocument).not.toHaveBeenCalled();
      unmount();

      // Without clicking Undo, deletion commits after 5s.
      renderWithProviders(
        <KnowledgePage
          destination={makeDestination({
            knowledgeTab: "drafts",
            knowledgeDocId: DRAFT_1_ID,
          })}
        />,
      );
      await vi.waitFor(() => {
        expect(screen.getByRole("button", { name: "Discard draft" })).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
      expect(mockApi.deleteKnowledgeDocument).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5000);
      expect(mockApi.deleteKnowledgeDocument).toHaveBeenCalledWith(DRAFT_1_ID);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears optimistic navigation override on route transitions so browser Back returns cleanly", async () => {
    const adapter = makeAdapter();
    const { rerender, qc } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
      adapter,
    );

    const main = screen.getByTestId("knowledge-content-pane");
    fireEvent.click(await within(main).findByRole("button", { name: "Database" }));
    expect(adapter.push).toHaveBeenCalledWith(
      expect.stringContaining(`folder=${FOLDER_1_ID}`),
    );

    // Router commits the folder destination.
    rerender(
      <QueryClientProvider client={qc}>
        <NavigationProvider value={adapter}>
          <KnowledgePage
            destination={makeDestination({ knowledgeFolderId: FOLDER_1_ID })}
          />
        </NavigationProvider>
      </QueryClientProvider>,
    );
    expect(
      await within(screen.getByTestId("knowledge-content-pane")).findByRole("heading", {
        name: "Database",
      }),
    ).toBeInTheDocument();

    // Browser Back restores the original top-level destination; stale override must NOT snap back.
    rerender(
      <QueryClientProvider client={qc}>
        <NavigationProvider value={adapter}>
          <KnowledgePage destination={makeDestination()} />
        </NavigationProvider>
      </QueryClientProvider>,
    );
    expect(
      await within(screen.getByTestId("knowledge-content-pane")).findByRole("button", {
        name: "Create knowledge base",
      }),
    ).toBeInTheDocument();
  });
});

describe("DistillToKnowledgeDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.listKnowledgeFolders.mockResolvedValue([]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([]);
    mockApi.createKnowledgeDocument.mockResolvedValue(
      makeDoc({ id: DOC_2_ID, title: "Fallback note" }),
    );
  });

  it("shows fallback banner when server LLM is unconfigured and saves edited note", async () => {
    const fallbackResult: KnowledgeDistillResult = {
      worthy: true,
      reason: "Server LLM is unconfigured",
      suggested_action: "create",
      title: "Chat Debugging Notes",
      summary: "Captured directly from conversation",
      content: "## Transcript\n\nCheck migration lock.",
      tags: ["chat"],
      source_type: "chat",
      source_workspace_id: WS_1_ID,
      source_ref_id: CHAT_1_ID,
      source_title: "Debug Session",
      llm_fallback: true,
      fallback_reason: "no LLM configured",
    };
    mockApi.distillKnowledge.mockResolvedValue(fallbackResult);

    const onOpenChange = vi.fn();
    renderWithProviders(
      <DistillToKnowledgeDialog
        open
        onOpenChange={onOpenChange}
        sourceType="chat"
        sourceWorkspaceId={WS_1_ID}
        sourceRefId={CHAT_1_ID}
      />,
    );

    expect(
      await screen.findByText(/Server LLM is not configured/),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Chat Debugging Notes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save to library" }));
    await waitFor(() => {
      expect(mockApi.createKnowledgeDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Chat Debugging Notes",
          origin: "distill_manual",
          source_type: "chat",
          source_workspace_id: WS_1_ID,
          source_ref_id: CHAT_1_ID,
        }),
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("fetches target document when absent from top-200 list before merging and preserves target title/summary/body", async () => {
    const remoteTarget = makeDoc({
      id: DOC_2_ID,
      title: "Original Production Runbook",
      summary: "Existing summary to preserve",
      content: "# Original Runbook\n\nStep 1: Verify health checks.",
      tags: ["ops", "runbook"],
    });
    mockApi.listKnowledgeDocuments.mockResolvedValue([]);
    mockApi.getKnowledgeDocument.mockResolvedValue(remoteTarget);
    mockApi.updateKnowledgeDocument.mockResolvedValue({
      ...remoteTarget,
      content: `${remoteTarget.content}\n\n---\n\n## New Section\n\nStep 2: Check locks.`,
    });
    mockApi.distillKnowledge.mockResolvedValue({
      worthy: true,
      reason: "Extends production runbook",
      suggested_action: "merge",
      suggested_target_doc_id: DOC_2_ID,
      suggested_target_title: "Original Production Runbook",
      title: "Draft Proposed Title",
      summary: "Draft proposed summary",
      content: "## New Section\n\nStep 2: Check locks.",
      tags: ["runbook", "locks"],
      source_type: "issue",
      source_workspace_id: WS_1_ID,
      source_ref_id: CHAT_1_ID,
      source_title: "Lock investigation",
      llm_fallback: false,
    });

    const onOpenChange = vi.fn();
    renderWithProviders(
      <DistillToKnowledgeDialog
        open
        onOpenChange={onOpenChange}
        sourceType="issue"
        sourceWorkspaceId={WS_1_ID}
        sourceRefId={CHAT_1_ID}
      />,
    );

    expect(
      await screen.findByDisplayValue("Draft Proposed Title"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Merge into note" }));
    await waitFor(() => {
      expect(mockApi.getKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID);
      expect(mockApi.updateKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID, {
        title: "Original Production Runbook",
        summary: "Existing summary to preserve",
        content:
          "# Original Runbook\n\nStep 1: Verify health checks.\n\n---\n\n## New Section\n\nStep 2: Check locks.",
        tags: ["ops", "runbook", "locks"],
      });
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("refuses to overwrite target document when fetching missing merge target fails", async () => {
    mockApi.listKnowledgeDocuments.mockResolvedValue([]);
    mockApi.getKnowledgeDocument.mockRejectedValue(new Error("network error"));
    mockApi.distillKnowledge.mockResolvedValue({
      worthy: true,
      reason: "Extends runbook",
      suggested_action: "merge",
      suggested_target_doc_id: DOC_2_ID,
      suggested_target_title: "Original Production Runbook",
      title: "Draft Proposed Title",
      summary: "Draft proposed summary",
      content: "## New Section",
      tags: ["ops"],
      source_type: "issue",
      source_workspace_id: WS_1_ID,
      source_ref_id: CHAT_1_ID,
      source_title: "Lock investigation",
      llm_fallback: false,
    });

    const onOpenChange = vi.fn();
    renderWithProviders(
      <DistillToKnowledgeDialog
        open
        onOpenChange={onOpenChange}
        sourceType="issue"
        sourceWorkspaceId={WS_1_ID}
        sourceRefId={CHAT_1_ID}
      />,
    );

    expect(
      await screen.findByDisplayValue("Draft Proposed Title"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Merge into note" }));
    await waitFor(() => {
      expect(mockApi.getKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID);
    });
    expect(mockApi.updateKnowledgeDocument).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("KnowledgeMentionCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.listKnowledgeDocuments.mockResolvedValue([makeDoc()]);
  });

  it("renders a real anchor pointing to the account-level knowledge path", async () => {
    renderWithProviders(
      <KnowledgeMentionCard
        documentId={DOC_1_ID}
        fallbackLabel="Postgres Index Checklist"
      />,
    );

    const anchor = (await screen.findByText("Postgres Index Checklist")).closest("a");
    expect(anchor).toHaveAttribute(
      "href",
      `/account?view=knowledge&doc=${DOC_1_ID}`,
    );
  });
});

describe("KnowledgePage Batch 2 (distillation jobs, markdown import/export)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.listKnowledgeFolders.mockResolvedValue([makeFolder()]);
    mockApi.listKnowledgeTags.mockResolvedValue([{ tag: "postgres", count: 1 }]);
    mockApi.getKnowledgeCounts.mockResolvedValue({
      active: 1,
      draft: 1,
      archived: 0,
    });
    mockApi.listKnowledgeDocuments.mockResolvedValue([makeDoc()]);
    mockApi.getKnowledgeDocument.mockResolvedValue(makeDoc());
    mockApi.listKnowledgeDistillationJobs.mockResolvedValue([
      {
        id: "job-failed-1",
        source_type: "chat",
        source_workspace_id: WS_1_ID,
        source_ref_id: CHAT_1_ID,
        source_message_count: 6,
        trigger_mode: "auto",
        status: "failed",
        result_document_id: null,
        error_code: "llm_unconfigured",
        created_at: "2026-12-22T08:00:00Z",
        updated_at: "2026-12-22T08:01:00Z",
        completed_at: "2026-12-22T08:01:00Z",
      },
      {
        id: "job-done-1",
        source_type: "issue",
        source_workspace_id: WS_1_ID,
        source_ref_id: DOC_2_ID,
        source_message_count: 4,
        trigger_mode: "auto",
        status: "completed",
        result_document_id: DRAFT_1_ID,
        error_code: "",
        created_at: "2026-12-22T09:00:00Z",
        updated_at: "2026-12-22T09:01:00Z",
        completed_at: "2026-12-22T09:01:00Z",
      },
    ]);
    mockApi.retryKnowledgeDistillationJob.mockResolvedValue({
      id: "job-failed-1",
      source_type: "chat",
      source_workspace_id: WS_1_ID,
      source_ref_id: CHAT_1_ID,
      source_message_count: 6,
      trigger_mode: "auto",
      status: "queued",
      result_document_id: null,
      error_code: "",
      created_at: "2026-12-22T08:00:00Z",
      updated_at: "2026-12-22T09:05:00Z",
      completed_at: null,
    });
  });

  it("opens the distillation jobs sheet in drafts tab, retries a failed job, and opens a completed draft", async () => {
    const adapter = makeAdapter();
    renderWithProviders(
      <KnowledgePage destination={makeDestination({ knowledgeTab: "drafts" })} />,
      adapter,
    );

    const trigger = await screen.findByRole("button", { name: "Distillation jobs" });
    fireEvent.click(trigger);

    expect(
      await screen.findByText("Server LLM is not configured (MULTICA_LLM_*)."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(mockApi.retryKnowledgeDistillationJob).toHaveBeenCalledWith("job-failed-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open draft" }));
    expect(adapter.push).toHaveBeenCalledWith(
      expect.stringContaining(`doc=${DRAFT_1_ID}`),
    );
  });

  it("shows filtered empty state with reset action when a status filter has no jobs", async () => {
    mockApi.listKnowledgeDistillationJobs.mockImplementation(async (params) => {
      if (params?.status === "queued") {
        return [];
      }
      return [
        {
          id: "job-failed-1",
          source_type: "chat",
          source_workspace_id: WS_1_ID,
          source_ref_id: CHAT_1_ID,
          source_message_count: 6,
          trigger_mode: "auto",
          status: "failed",
          result_document_id: null,
          error_code: "llm_unconfigured",
          created_at: "2026-12-22T08:00:00Z",
          updated_at: "2026-12-22T08:01:00Z",
          completed_at: "2026-12-22T08:01:00Z",
        },
      ];
    });

    const adapter = makeAdapter();
    renderWithProviders(
      <KnowledgePage destination={makeDestination({ knowledgeTab: "drafts" })} />,
      adapter,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Distillation jobs" }));
    expect(
      await screen.findByText("Server LLM is not configured (MULTICA_LLM_*)."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Queued" }));
    expect(await screen.findByText("No Queued distillation jobs")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View all jobs" }));
    expect(
      await screen.findByText("Server LLM is not configured (MULTICA_LLM_*)."),
    ).toBeInTheDocument();
  });

  it("imports a local Markdown file with frontmatter and navigates to the new note", async () => {
    const createdDoc = makeDoc({
      id: DOC_2_ID,
      title: "Redis Failover",
      summary: "Sentinel checklist",
      tags: ["redis", "ops"],
      content: "Step 1: promote replica.",
    });
    mockApi.createKnowledgeDocument.mockResolvedValue(createdDoc);
    mockApi.getKnowledgeDocument.mockResolvedValue(createdDoc);

    const adapter = makeAdapter();
    renderWithProviders(<KnowledgePage destination={makeDestination()} />, adapter);

    const fileInput = await screen.findByLabelText("Import .md");
    const mdContent = [
      "---",
      "summary: Sentinel checklist",
      "tags: [Redis, ops]",
      "---",
      "",
      "# Redis Failover",
      "",
      "Step 1: promote replica.",
    ].join("\n");
    const file = new File([mdContent], "redis.md", { type: "text/markdown" });
    Object.defineProperty(file, "text", {
      value: () => Promise.resolve(mdContent),
    });

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(mockApi.createKnowledgeDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Redis Failover",
          summary: "Sentinel checklist",
          tags: ["redis", "ops"],
          content: "Step 1: promote replica.",
          status: "active",
          origin: "manual",
        }),
      );
    });
    expect(adapter.push).toHaveBeenCalledWith(
      expect.stringContaining(`doc=${DOC_2_ID}`),
    );
  });

  it("exports the active document as Markdown from the editor header", async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:knowledge-export");
    const revokeObjectURLSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      renderWithProviders(
        <KnowledgePage
          destination={makeDestination({ knowledgeDocId: DOC_1_ID })}
        />,
      );

      const exportBtn = await screen.findByRole("button", {
        name: "Export as .md",
      });
      fireEvent.click(exportBtn);

      expect(createObjectURLSpy).toHaveBeenCalledOnce();
      expect(clickSpy).toHaveBeenCalledOnce();
    } finally {
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });

  it("filters by knowledge kind and global scope, and renders live distillation health status", async () => {
    const specCard = makeDoc({
      id: DOC_2_ID,
      kind: "card",
      title: "Migration Rules Card",
      summary: "Zero foreign keys",
    });
    mockApi.getKnowledgeCounts.mockResolvedValue({
      active: 2,
      draft: 0,
      archived: 0,
      llm_configured: true,
      distillation_queued: 1,
      distillation_running: 1,
      distillation_failed: 0,
    });
    mockApi.listKnowledgeDocuments.mockImplementation(
      async (params?: { kind?: string; scope?: string }) => {
        if (params?.kind === "card") return [specCard];
        return [makeDoc(), specCard];
      },
    );

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    // Sidebar health strip reflects queued + running distillation jobs live.
    expect(await screen.findByText("2 distilling...")).toBeInTheDocument();

    const sidebar = screen.getByTestId("knowledge-tree-sidebar");
    fireEvent.click(within(sidebar).getByRole("button", { name: "Spec card" }));

    await waitFor(() => {
      expect(mockApi.listKnowledgeDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "active",
          kind: "card",
          include_content: false,
        }),
        expect.anything(),
      );
    });
    expect(
      await within(screen.getByTestId("knowledge-content-pane")).findByText("Migration Rules Card"),
    ).toBeInTheDocument();

    fireEvent.click(within(sidebar).getByRole("button", { name: "Global only" }));
    await waitFor(() => {
      expect(mockApi.listKnowledgeDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "active",
          kind: "card",
          scope: "global",
          include_content: false,
        }),
        expect.anything(),
      );
    });
  });

  it("supports dragging a note in the sidebar directory tree onto another folder or Unfiled", async () => {
    const folderA = makeFolder({ id: FOLDER_1_ID, name: "Database" });
    const folderB = makeFolder({ id: FOLDER_2_ID, name: "Runbooks" });
    const docInA = makeDoc({
      id: DOC_1_ID,
      folder_id: FOLDER_1_ID,
      title: "Postgres Index Checklist",
    });
    mockApi.listKnowledgeFolders.mockResolvedValue([folderA, folderB]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([docInA]);
    mockApi.updateKnowledgeDocument.mockImplementation(
      async (id: string, input: { folder_id?: string | null }) => ({
        ...docInA,
        id,
        folder_id: input.folder_id ?? null,
      }),
    );

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    const tree = await screen.findByRole("tree");
    const docBtn = await within(tree).findByRole("button", {
      name: "Postgres Index Checklist",
    });
    const docRow = docBtn.parentElement!;
    const targetFolderBtn = within(tree).getByRole("button", {
      name: "Runbooks",
    });
    const targetFolderRow = targetFolderBtn.parentElement!;

    const dragPayload = new Map<string, string>();
    const dataTransfer = {
      types: ["application/x-multica-knowledge-doc"],
      effectAllowed: "move",
      dropEffect: "move",
      setData: (type: string, value: string) => dragPayload.set(type, value),
      getData: (type: string) => dragPayload.get(type) ?? "",
      files: [],
    };

    fireEvent.dragStart(docRow, { dataTransfer });
    fireEvent.dragOver(targetFolderRow, { dataTransfer });
    fireEvent.drop(targetFolderRow, { dataTransfer });

    await waitFor(() => {
      expect(mockApi.updateKnowledgeDocument).toHaveBeenCalledWith(DOC_1_ID, {
        folder_id: FOLDER_2_ID,
      });
    });

    // Dragging onto the Unfiled view button clears folder_id to null.
    mockApi.updateKnowledgeDocument.mockClear();
    const sidebar = screen.getByTestId("knowledge-tree-sidebar");
    const unfiledBtn = within(sidebar).getByRole("button", { name: /Unfiled/ });
    fireEvent.dragStart(docRow, { dataTransfer });
    fireEvent.dragOver(unfiledBtn, { dataTransfer });
    fireEvent.drop(unfiledBtn, { dataTransfer });

    await waitFor(() => {
      expect(mockApi.updateKnowledgeDocument).toHaveBeenCalledWith(DOC_1_ID, {
        folder_id: null,
      });
    });
  });

  it("opens rich kind picker with descriptions and searchable hierarchical folder picker in document metadata strip", async () => {
    const parentFolder = makeFolder({
      id: FOLDER_1_ID,
      name: "Architecture",
      document_count: 3,
    });
    const childFolder = makeFolder({
      id: FOLDER_2_ID,
      parent_id: FOLDER_1_ID,
      name: "BUS-ARCH-Storage",
      document_count: 1,
    });
    const doc = makeDoc({
      id: DOC_1_ID,
      folder_id: FOLDER_1_ID,
      kind: "note",
      title: "Untitled Note",
    });
    mockApi.listKnowledgeFolders.mockResolvedValue([parentFolder, childFolder]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([doc]);
    mockApi.getKnowledgeDocument.mockResolvedValue(doc);
    mockApi.updateKnowledgeDocument.mockImplementation(
      async (id: string, input: Partial<KnowledgeDocument>) => ({
        ...doc,
        ...input,
        id,
      }),
    );

    renderWithProviders(
      <KnowledgePage
        destination={makeDestination({ knowledgeDocId: DOC_1_ID })}
      />,
    );

    // 1. Kind popover shows rich icon rows with descriptions and selects "Spec card".
    const kindTrigger = await screen.findByRole("button", {
      name: "Knowledge type",
    });
    fireEvent.click(kindTrigger);
    expect(
      await screen.findByText("Engineering rules, API contracts, and stack specs"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /Spec card/ }));

    // 2. Folder popover supports live search across nested tree folders.
    const folderTrigger = screen.getByRole("button", { name: "Folder" });
    fireEvent.click(folderTrigger);
    const searchInput = await screen.findByLabelText("Search folders...");
    fireEvent.change(searchInput, { target: { value: "Storage" } });
    const subOption = await screen.findByRole("option", {
      name: /BUS-ARCH-Storage/,
    });
    fireEvent.click(subOption);

    // Cmd+S persists both updated kind and folder_id.
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => {
      expect(mockApi.updateKnowledgeDocument).toHaveBeenCalledWith(
        DOC_1_ID,
        expect.objectContaining({
          kind: "card",
          folder_id: FOLDER_2_ID,
        }),
      );
    });
  });
});
