import { createRef, useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { WorkspaceSlugProvider } from "@multica/core/paths";
import { workspaceListOptions } from "@multica/core/workspace/queries";
import { ContentEditor, type ContentEditorRef } from "../editor/content-editor";
import { NavigationProvider } from "../navigation/context";
import { RESOURCES } from "../locales";
import { IssueDescriptionAssist } from "./issue-description-assist";

const optimize = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/api")>();
  const client = { optimizeIssueDescription: optimize };
  return { ...actual, api: client, getApi: () => client };
});

// jsdom supplies Range but no layout geometry; native ProseMirror focus uses it.
const rangeGeometry = ["getClientRects", "getBoundingClientRect"].map((name) => ({
  name, descriptor: Object.getOwnPropertyDescriptor(Range.prototype, name),
}));
beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});
afterAll(() => {
  for (const { name, descriptor } of rangeGeometry) {
    if (descriptor) Object.defineProperty(Range.prototype, name, descriptor);
    else Reflect.deleteProperty(Range.prototype, name);
  }
});

// Keep the real editor, Markdown parser, node views, readonly preview and mutation.
// Only the AI API is mocked; unrelated queries are disabled in this isolated host.
afterEach(() => vi.restoreAllMocks());

async function renderEditor(original: string) {
  const editorRef = createRef<ContentEditorRef>();
  const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  queryClient.setQueryData(workspaceListOptions().queryKey, [{
    id: "workspace-1", slug: "test", name: "Test", description: null, context: null,
    settings: {}, repos: [], issue_prefix: "TES", avatar_url: null,
    created_at: "2026-09-29T00:00:00Z", updated_at: "2026-09-29T00:00:00Z",
  }]);

  function Host() {
    const [value, setValue] = useState(original);
    return (
      <>
        <input aria-label="Issue title" />
        <ContentEditor ref={editorRef} defaultValue={original} onUpdate={setValue} debounceMs={500} />
        <IssueDescriptionAssist wsId="workspace-1" mode="manual" editorRef={editorRef} value={value}
          onChange={setValue} uploading={false} isBlocked={() => false} submitting={false} />
        <output aria-label="Persisted draft">{value}</output>
      </>
    );
  }

  const view = render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider locale="en" resources={RESOURCES}>
        <WorkspaceSlugProvider slug="test">
          <NavigationProvider value={{ push: () => {}, replace: () => {}, back: () => {}, pathname: "/test/issues", searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path) => `https://example.test${path}` }}>
            <Host />
          </NavigationProvider>
        </WorkspaceSlugProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(editorRef.current).not.toBeNull());
  return { ...view, editorRef, editor: document.querySelector<HTMLElement>(".ProseMirror")! };
}

it("preserves file cards, mentions and code through AI apply/undo and returns focus to the editor", async () => {
  const protectedContent = [
    "!file[report.pdf](/uploads/report.pdf)",
    "[@Alice](mention://member/alice)",
    "```ts\nconst result = compute(1, 2);\n```",
  ].join("\n\n");
  const original = `Review this report.\n\n${protectedContent}`;
  const optimized = `Review the report and explain the result.\n\n${protectedContent}`;
  optimize.mockResolvedValue({ text: optimized, questions: ["Which milestone?"] });
  const { editorRef, editor } = await renderEditor(original);
  await waitFor(() => expect(editorRef.current?.getMarkdown()).toContain("!file[report.pdf](/uploads/report.pdf)"));
  const originalSerialized = editorRef.current!.getMarkdown().trim();
  expect(editor.querySelector('[data-type="fileCard"]')).not.toBeNull();
  expect(editor.querySelector(".mention")).toHaveTextContent("@Alice");
  expect(editor.querySelector("pre")).toHaveTextContent("const result = compute(1, 2);");

  await userEvent.click(screen.getByRole("button", { name: "Refine description" }));
  await screen.findByRole("button", { name: "Undo" });
  expect(optimize).toHaveBeenCalledWith(
    expect.objectContaining({ text: originalSerialized, mode: "manual" }),
    expect.objectContaining({ workspaceId: "workspace-1", signal: expect.any(AbortSignal), onText: expect.any(Function) }),
  );
  expect(editor).toHaveTextContent("Review the report and explain the result.");
  expect(editorRef.current!.getMarkdown()).toContain(protectedContent);
  expect(screen.getByLabelText("Persisted draft")).toHaveTextContent("Review the report and explain the result.");
  expect(editorRef.current!.getMarkdown()).not.toContain("Which milestone?");
  await waitFor(() => expect(editor).toHaveFocus());

  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(editorRef.current!.getMarkdown().trim()).toBe(originalSerialized);
  expect(screen.getByLabelText("Persisted draft").textContent).toBe(originalSerialized);
  await waitFor(() => expect(editor).toHaveFocus());

  let resolve!: (value: { text: string; questions: string[] }) => void;
  optimize.mockReturnValueOnce(new Promise<{ text: string; questions: string[] }>((done) => { resolve = done; }));
  await userEvent.click(screen.getByRole("button", { name: "Refine description" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Issue title" }), "My title");
  await act(async () => { resolve({ text: optimized, questions: [] }); });
  expect(editor).toHaveTextContent("Review the report and explain the result.");
  expect(screen.getByRole("textbox", { name: "Issue title" })).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "Issue title" })).toHaveValue("My title");
});

it.each(["answer", "title", "assistant"] as const)("honors the current %s focus when the queued editor frame runs", async (target) => {
  let resolve!: (value: { text: string; questions: string[] }) => void;
  optimize.mockReturnValueOnce(new Promise<{ text: string; questions: string[] }>((done) => { resolve = done; }));
  const { editor } = await renderEditor("Diagnose the refund failure.");
  await userEvent.click(screen.getByRole("button", { name: "Refine description" }));
  const control = screen.getByRole("button", { name: "Cancel" });
  expect(control).toHaveFocus();

  // Hold the real editor's deferred focus until after the next user action.
  const frames: FrameRequestCallback[] = [];
  const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  await act(async () => { resolve({ text: "Diagnose and explain the refund failure.", questions: ["Which refund should be examined?"] }); });
  const answer = screen.getByRole("textbox", { name: "Which refund should be examined?" });
  expect(frames.length).toBeGreaterThan(0);
  if (target === "answer") {
    await userEvent.type(answer, "The latest refund.");
    expect(answer).toHaveFocus();
  } else if (target === "title") {
    await userEvent.type(screen.getByRole("textbox", { name: "Issue title" }), "Refund report");
  } else {
    expect(control).toHaveFocus();
  }

  // Restore scheduling before draining: floating layout work owns recurring
  // frames. Then cross the next real frame so nested focus cannot escape checks.
  requestFrame.mockRestore();
  await act(async () => {
    for (const callback of frames) callback(performance.now());
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  });
  if (target === "answer") {
    expect(answer).toHaveFocus();
    expect(answer).toHaveValue("The latest refund.");
  } else if (target === "title") {
    expect(screen.getByRole("textbox", { name: "Issue title" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Issue title" })).toHaveValue("Refund report");
  } else {
    expect(editor).toHaveFocus();
  }
  expect(editor).toHaveTextContent("Diagnose and explain the refund failure.");
});
