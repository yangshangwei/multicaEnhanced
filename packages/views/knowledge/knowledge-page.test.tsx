import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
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
  buildKnowledgeFolderTree,
  flattenKnowledgeFolderOptions,
  DistillToKnowledgeDialog,
  KnowledgeMentionCard,
  KnowledgePage,
} from "./index";

const DOC_1_ID = "11111111-1111-4111-8111-111111111111";
const DOC_2_ID = "22222222-2222-4222-8222-222222222222";
const DRAFT_1_ID = "33333333-3333-4333-8333-333333333333";
const FOLDER_1_ID = "44444444-4444-4444-8444-444444444444";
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
}));

vi.mock("@multica/core/api", () => ({
  api: mockApi,
}));

vi.mock("../rich-content", () => ({
  RichContent: ({ content }: { content: string }) => (
    <div data-testid="rich-content">{content}</div>
  ),
}));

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
  it("builds nested folder trees and breaks cycles safely", () => {
    const folders: KnowledgeFolder[] = [
      {
        id: "f-root",
        parent_id: null,
        name: "Engineering",
        position: 0,
        created_at: "",
        updated_at: "",
      },
      {
        id: "f-child",
        parent_id: "f-root",
        name: "Runbooks",
        position: 0,
        created_at: "",
        updated_at: "",
      },
      {
        id: "f-cycle-a",
        parent_id: "f-cycle-b",
        name: "Cycle A",
        position: 1,
        created_at: "",
        updated_at: "",
      },
      {
        id: "f-cycle-b",
        parent_id: "f-cycle-a",
        name: "Cycle B",
        position: 2,
        created_at: "",
        updated_at: "",
      },
    ];
    const tree = buildKnowledgeFolderTree(folders);
    const flat = flattenKnowledgeFolderOptions(tree);
    expect(flat.map((item) => item.label)).toEqual([
      "Engineering",
      "Engineering / Runbooks",
      "Cycle A",
      "Cycle B",
    ]);
  });
});

describe("KnowledgePage", () => {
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
    const folders: KnowledgeFolder[] = [
      {
        id: FOLDER_1_ID,
        parent_id: null,
        name: "Database",
        position: 0,
        created_at: "2026-12-20T00:00:00Z",
        updated_at: "2026-12-20T00:00:00Z",
      },
    ];
    const counts: KnowledgeCounts = { active: 1, draft: 1, archived: 0 };
    const tags: KnowledgeTagCount[] = [
      { tag: "postgres", count: 1 },
      { tag: "migrations", count: 1 },
    ];

    mockApi.listKnowledgeFolders.mockResolvedValue(folders);
    mockApi.getKnowledgeCounts.mockResolvedValue(counts);
    mockApi.listKnowledgeTags.mockResolvedValue(tags);
    mockApi.listKnowledgeDocuments.mockImplementation(
      async (params?: { status?: string }) => {
        if (params?.status === "draft") {
          return [mergeDraftDoc];
        }
        if (params?.status === "archived") {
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
    mockApi.publishKnowledgeDraft.mockResolvedValue({
      ...mergeDraftDoc,
      status: "active",
    });
    mockApi.mergeKnowledgeDraft.mockResolvedValue({
      ...activeDoc,
      content: `${activeDoc.content}\n\n---\n\n${mergeDraftDoc.content}`,
    });
  });

  it("renders gallery overview, toggles grid/list views, opens focused editor, and creates a note", async () => {
    const destination: AccountKnowledgeDestination = {
      view: "knowledge",
      issueId: null,
      commentId: null,
      knowledgeTab: "all",
      knowledgeDocId: null,
      knowledgeFolderId: null,
      knowledgeTag: null,
    };

    renderWithProviders(<KnowledgePage destination={destination} />);

    expect(await screen.findByText("Build an AI-Native")).toBeInTheDocument();
    expect(await screen.findByText("Postgres Index Checklist")).toBeInTheDocument();
    expect(screen.getByText("Database")).toBeInTheDocument();

    const listButton = screen.getByRole("button", { name: "List view" });
    const gridButton = screen.getByRole("button", { name: "Grid view" });
    expect(gridButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(listButton);
    expect(listButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(gridButton);

    fireEvent.click(screen.getByText("Postgres Index Checklist"));
    expect(
      await screen.findByDisplayValue("Postgres Index Checklist"),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Back to Knowledge Base" }),
    );
    expect(await screen.findByText("Build an AI-Native")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New note" }));
    await waitFor(() => {
      expect(mockApi.createKnowledgeDocument).toHaveBeenCalledTimes(1);
    });
  });

  it("renders draft review bar with target preview toggle, publish, and merge actions", async () => {
    const destination: AccountKnowledgeDestination = {
      view: "knowledge",
      issueId: null,
      commentId: null,
      knowledgeTab: "drafts",
      knowledgeDocId: DRAFT_1_ID,
      knowledgeFolderId: null,
      knowledgeTag: null,
    };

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
