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

vi.mock("@multica/core/api", () => ({
  api: mockApi,
}));

vi.mock("../rich-content", () => ({
  RichContent: ({ content }: { content: string }) => (
    <div data-testid="rich-content">{content}</div>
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

  it("renders slot-1 dashed create card, knowledge base cards with clean footer, toggles grid/list, and navigates into a knowledge base", async () => {
    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

    expect(await screen.findByText("Build an AI-Native")).toBeInTheDocument();
    expect(await screen.findByText("1 knowledge base · 1 note")).toBeInTheDocument();

    // Slot 1 is always the dashed Create knowledge base card.
    const galleryItems = screen.getAllByRole("listitem");
    expect(within(galleryItems[0]!).getByRole("button", { name: "Create knowledge base" })).toBeInTheDocument();
    expect(within(galleryItems[1]!).getByRole("button", { name: "Database" })).toBeInTheDocument();
    expect(screen.getByText("PostgreSQL migrations and query optimization playbooks")).toBeInTheDocument();

    // Footer stays clean with no link-workspace button.
    expect(screen.queryByText(/link workspace|关联工作区/i)).not.toBeInTheDocument();

    // Toggle to list view and verify list-view create entry exists.
    const listButton = screen.getByRole("button", { name: "List view" });
    const gridButton = screen.getByRole("button", { name: "Grid view" });
    expect(gridButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(listButton);
    expect(listButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Create knowledge base" })).toBeInTheDocument();
    fireEvent.click(gridButton);

    // Click the Database card body to enter the knowledge base split workspace.
    fireEvent.click(screen.getByText("PostgreSQL migrations and query optimization playbooks"));

    // Split workspace renders breadcrumb, directory tree, and overview pane when no doc is selected.
    expect(
      await screen.findByRole("navigation", { name: "Knowledge base breadcrumb" }),
    ).toBeInTheDocument();
    const tree = await screen.findByRole("tree");
    expect(within(tree).getByText("Postgres Index Checklist")).toBeInTheDocument();
    expect(
      screen.getByText("Select a note from the directory tree on the left, or open a recently updated note below."),
    ).toBeInTheDocument();

    // Clicking a note in the left directory tree opens it in preview mode on the right with a tab.
    fireEvent.click(within(tree).getByRole("button", { name: "Postgres Index Checklist" }));
    expect(await screen.findByTestId("rich-content")).toHaveTextContent(
      "Use CONCURRENTLY.",
    );
    expect(
      screen.getByRole("tab", { name: "Postgres Index Checklist" }),
    ).toHaveAttribute("aria-selected", "true");

    // Switching to Edit mode exposes the editable title input in place while keeping the tree visible.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(
      await screen.findByDisplayValue("Postgres Index Checklist"),
    ).toBeInTheDocument();
    expect(screen.getByRole("tree")).toBeInTheDocument();

    // Creating a note via "+ Add knowledge" -> "New Markdown note" pre-assigns the knowledge base folder_id.
    fireEvent.click(screen.getByRole("button", { name: "Add knowledge" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New Markdown note" }));
    await waitFor(() => {
      expect(mockApi.createKnowledgeDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          folder_id: FOLDER_1_ID,
        }),
      );
    });

    // Clicking "Knowledge Base" in the top breadcrumb returns to the gallery view.
    fireEvent.click(screen.getByRole("button", { name: "Knowledge Base" }));
    expect(await screen.findByText("Build an AI-Native")).toBeInTheDocument();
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

    // Open both notes to verify multi-document tabs on the right pane.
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

    // Closing the last tab returns to the knowledge base overview pane.
    fireEvent.click(screen.getByRole("button", { name: "Close Postgres Index Checklist" }));
    expect(
      await screen.findByText("Select a note from the directory tree on the left, or open a recently updated note below."),
    ).toBeInTheDocument();

    // Search filters the tree in real time and surfaces matching count.
    const searchInput = screen.getByRole("textbox", {
      name: "Search folders and notes in this knowledge base",
    });
    fireEvent.change(searchInput, { target: { value: "Failover" } });
    expect(screen.getByText("1 matching note")).toBeInTheDocument();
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

  it("shows the dashed create card even with 0 folders and creates a knowledge base with name and summary", async () => {
    mockApi.listKnowledgeFolders.mockResolvedValue([]);
    mockApi.listKnowledgeDocuments.mockResolvedValue([]);
    mockApi.getKnowledgeCounts.mockResolvedValue({ active: 0, draft: 0, archived: 0 });

    renderWithProviders(<KnowledgePage destination={makeDestination()} />);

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

  it("supports double-click inline rename without navigating, with Enter, Esc, blur, IME, and empty-input guards", async () => {
    const { adapter } = renderWithProviders(
      <KnowledgePage destination={makeDestination()} />,
    );

    const titleBtn = await screen.findByRole("button", { name: "Database" });

    // Double-click enters inline rename without triggering navigation.
    fireEvent.doubleClick(titleBtn);
    expect(adapter.replace).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", { name: "Rename Database" });
    expect(input).toHaveFocus();

    // Clicking inside the inline input region must not navigate.
    fireEvent.click(input);
    expect(adapter.replace).not.toHaveBeenCalled();

    // IME Enter composition must not submit prematurely.
    fireEvent.change(input, { target: { value: "Database Core" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Escape cancels and reverts without calling API.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Rename Database" })).not.toBeInTheDocument();

    // Empty / whitespace-only commit reverts without calling API.
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
    const input2 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input2, { target: { value: "   " } });
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Non-IME Enter commits rename via API.
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
    const input3 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input3, { target: { value: "Core Databases" } });
    fireEvent.keyDown(input3, { key: "Enter" });
    await waitFor(() => {
      expect(mockApi.updateKnowledgeFolder).toHaveBeenCalledWith(FOLDER_1_ID, {
        name: "Core Databases",
      });
    });

    // Blur commits rename via API.
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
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
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
    const input5 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input5, { target: { value: "  Database  " } });
    fireEvent.keyDown(input5, { key: "Enter" });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    // Confirm and cancel icon buttons work without triggering premature blur.
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
    const input6 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input6, { target: { value: "Temp Name" } });
    const cancelBtn = screen.getByRole("button", { name: "Cancel rename" });
    fireEvent.blur(input6, { relatedTarget: cancelBtn });
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();
    fireEvent.click(cancelBtn);
    expect(mockApi.updateKnowledgeFolder).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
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
    fireEvent.doubleClick(screen.getByRole("button", { name: "Database" }));
    const input8 = screen.getByRole("textbox", { name: "Rename Database" });
    fireEvent.change(input8, { target: { value: "Will Fail" } });
    fireEvent.keyDown(input8, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: "Rename Database" }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Database" })).toBeInTheDocument();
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
      const moreButton = await screen.findByRole("button", {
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

    const moreButton = await screen.findByRole("button", {
      name: "More actions for Database",
    });

    // 1. Menu -> Rename enters inline edit mode without navigating.
    fireEvent.click(moreButton);
    expect(adapter.replace).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const renameInput = await screen.findByRole("textbox", {
      name: "Rename Database",
    });
    expect(renameInput).toHaveFocus();
    fireEvent.keyDown(renameInput, { key: "Escape" });

    // 2. Menu -> New subfolder opens create dialog with parent_id.
    fireEvent.click(
      screen.getByRole("button", { name: "More actions for Database" }),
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
      screen.getByRole("button", { name: "More actions for Database" }),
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

    expect(await screen.findByText("Unfiled notes")).toBeInTheDocument();
    const noteTitleBtn = screen.getByRole("button", { name: "Quick Scratchpad" });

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
      screen.getByRole("button", { name: "More actions for Quick Scratchpad" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("Delete this note?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(mockApi.deleteKnowledgeDocument).toHaveBeenCalledWith(DOC_2_ID);
    });
  });

  it("renders draft review bar with target preview toggle, publish, and merge actions", async () => {
    const destination = makeDestination({
      knowledgeTab: "drafts",
      knowledgeDocId: DRAFT_1_ID,
    });

    renderWithProviders(<KnowledgePage destination={destination} />);

    expect(
      await screen.findByText("Pending distillation draft"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Recurring migration rule from code review feedback/),
    ).toBeInTheDocument();

    const compareButton = await screen.findByRole("button", {
      name: "Compare target note",
    });
    fireEvent.click(compareButton);
    expect(await screen.findByTestId("rich-content")).toHaveTextContent(
      "Use CONCURRENTLY.",
    );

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
        error_code: "llm_not_configured",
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
    expect(adapter.replace).toHaveBeenCalledWith(
      expect.stringContaining(`doc=${DRAFT_1_ID}`),
    );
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
    expect(adapter.replace).toHaveBeenCalledWith(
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
});
