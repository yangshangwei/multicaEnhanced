vi.mock("@multica/core/hooks", () => ({ useOptionalWorkspaceId: () => undefined }));
// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { api } from "@multica/core/api";
import type { SupportedLocale } from "@multica/core/i18n";
import type { AgentRuntime, AgentTask } from "@multica/core/types/agent";
import { useTranscriptViewStore } from "@multica/core/agents/stores";
import { renderWithI18n } from "../../test/i18n";
import { AgentTranscriptDialog, findRootCauseStepSeq } from "./agent-transcript-dialog";
import type { TimelineItem } from "./build-timeline";

const copyTextMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock("@multica/core/api", () => ({
  api: {
    getAgent: vi.fn().mockResolvedValue(null),
    listRuntimes: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@multica/ui/lib/clipboard", () => ({
  copyText: copyTextMock,
}));

// Real react-virtuoso renders no data rows under jsdom's zero-height viewport,
// so stub it with a flat render to make rows visible to these tests.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
    computeItemKey,
  }: {
    data: TimelineItem[];
    itemContent: (i: number, item: TimelineItem) => ReactNode;
    computeItemKey: (i: number, item: TimelineItem) => number;
  }) => (
    <div>
      {data.map((item, i) => (
        <div key={computeItemKey(i, item)}>{itemContent(i, item)}</div>
      ))}
    </div>
  ),
}));

vi.mock("../actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

vi.mock("@multica/ui/components/ui/dialog", () => ({
  // Popup sizing/identity is covered by common/popup-maximize.test.tsx.
  DialogMaximize: () => null,
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <>{children}</> : null,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock("@multica/ui/components/ui/dropdown-menu", async () => {
  const React = await import("react");
  const RadioContext = React.createContext<{
    value?: string;
    onValueChange?: (value: string) => void;
  }>({});

  return {
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({
    render,
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { render?: React.ReactElement }) =>
    render ? (
      React.cloneElement(render, props, children)
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuCheckboxItem: ({
    checked,
    onCheckedChange,
    children,
  }: {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    children: ReactNode;
  }) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked === true}
      onClick={() => onCheckedChange?.(checked !== true)}
    >
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
    className: _className,
  }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuRadioGroup: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (value: string) => void;
    children: ReactNode;
  }) => (
    <RadioContext.Provider value={{ value, onValueChange }}>{children}</RadioContext.Provider>
  ),
  DropdownMenuRadioItem: ({
    value,
    children,
  }: {
    value: string;
    children: ReactNode;
  }) => {
    const ctx = React.useContext(RadioContext);
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={ctx.value === value}
        onClick={() => ctx.onValueChange?.(value)}
      >
        {children}
      </button>
    );
  },
  };
});

// The transcript body renders agent markdown through RichContent; stub it to
// keep these tests independent of the markdown pipeline.
vi.mock("../../rich-content", () => ({
  RichContent: ({ content }: { content: string }) => (
    <div data-testid="rich-content">{content}</div>
  ),
}));

const baseTask: AgentTask = {
  id: "task-1",
  agent_id: "",
  runtime_id: "",
  issue_id: "issue-1",
  status: "completed",
  priority: 0,
  dispatched_at: null,
  started_at: "2026-06-08T08:00:00Z",
  completed_at: "2026-06-08T08:01:00Z",
  result: null,
  error: null,
  created_at: "2026-06-08T08:00:00Z",
};

const liveTask: AgentTask = {
  ...baseTask,
  runtime_id: "runtime-1",
  status: "running",
  completed_at: null,
};

function runtimeFor(provider: string): AgentRuntime {
  return {
    id: "runtime-1",
    workspace_id: "workspace-1",
    daemon_id: "daemon-1",
    name: `${provider} runtime`,
    runtime_mode: "local",
    provider,
    launch_header: "",
    status: "online",
    device_info: "",
    metadata: {},
    owner_id: "owner-1",
    visibility: "private",
    last_seen_at: null,
    created_at: "2026-06-08T08:00:00Z",
    updated_at: "2026-06-08T08:00:00Z",
  };
}

const items: TimelineItem[] = [
  {
    seq: 1,
    type: "text",
    content: "Agent summary\nAgent hidden detail",
  },
  {
    seq: 2,
    type: "thinking",
    content: "Thinking summary\nThinking hidden detail",
  },
  {
    seq: 3,
    type: "tool_use",
    tool: "terminal",
    input: { command: "pnpm test" },
  },
];

function renderDialog(
  dialogItems: TimelineItem[] = items,
  options: {
    task?: AgentTask;
    isLive?: boolean;
    locale?: SupportedLocale;
  } = {},
) {
  return renderWithI18n(
    <AgentTranscriptDialog
      open
      onOpenChange={vi.fn()}
      task={options.task ?? baseTask}
      items={dialogItems}
      agentName="Codex"
      isLive={options.isLive}
    />,
    { locale: options.locale },
  );
}

beforeEach(() => {
  cleanup();
  copyTextMock.mockClear();
  vi.mocked(api.listRuntimes).mockResolvedValue([]);
  useTranscriptViewStore.setState({
    sortDirection: "chronological",
    selectedFilterKeys: [],
  });
});

afterEach(() => {
  cleanup();
});

describe("AgentTranscriptDialog", () => {
  it("explains unavailable live events for an empty Antigravity transcript", async () => {
    vi.mocked(api.listRuntimes).mockResolvedValue([runtimeFor("antigravity")]);

    renderDialog([], { task: liveTask, isLive: true });

    expect(
      await screen.findByText(
        "Antigravity does not currently provide live execution events. The transcript will be available after the task completes.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Waiting for events...")).not.toBeInTheDocument();
  });

  it("keeps waiting for live events from other runtimes", async () => {
    vi.mocked(api.listRuntimes).mockResolvedValue([runtimeFor("hermes")]);

    renderDialog([], { task: liveTask, isLive: true });

    // Runtime detail now lives in the ⓘ popover; its trigger appearing proves
    // the runtime loaded. The non-antigravity live state still waits.
    await screen.findByRole("button", { name: "Run details" });
    expect(screen.getByText("Waiting for events...")).toBeInTheDocument();
  });

  it("preserves selected filters across dialog remounts unconditionally", () => {
    const first = renderDialog();

    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Thinking" }));

    expect(screen.queryByTestId("rich-content")).not.toBeInTheDocument();
    expect(screen.getByText(/Thinking summary/)).toBeInTheDocument();
    expect(useTranscriptViewStore.getState().selectedFilterKeys).toEqual(["thinking"]);

    first.unmount();
    renderDialog();

    expect(screen.queryByTestId("rich-content")).not.toBeInTheDocument();
    expect(screen.getByText(/Thinking summary/)).toBeInTheDocument();
  });

  it("ignores stale persisted filter keys that are not available in the current transcript", () => {
    useTranscriptViewStore.setState({
      selectedFilterKeys: ["thinking"],
    });

    renderDialog([
      {
        seq: 1,
        type: "text",
        content: "Only agent summary\nOnly agent hidden detail",
      },
    ]);

    expect(screen.getByTestId("rich-content")).toHaveTextContent("Only agent summary");
    expect(screen.queryByText("No execution data recorded.")).not.toBeInTheDocument();
  });

  it("reads agent prose in place and keeps tool detail one click away", () => {
    renderDialog();

    // The report is the narrative and renders whole; a tool call is a line
    // whose body waits in the inspector. This inversion is the redesign.
    expect(screen.getByTestId("rich-content")).toHaveTextContent("Agent hidden detail");
    expect(screen.queryByText(/"command": "pnpm test"/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /pnpm test/ }));

    expect(screen.getByText(/"command": "pnpm test"/)).toBeInTheDocument();
  });

  // Regression, #7125: a run of short prose steps under a long agent name put
  // the same semibold name above every one-line body, so the row's heaviest
  // element was the one value that never changes. Identity belongs to the run,
  // and the header already carries it.
  it("states the agent once in the header, not on every prose row", () => {
    renderWithI18n(
      <AgentTranscriptDialog
        open
        onOpenChange={vi.fn()}
        task={{ ...baseTask, agent_id: "agent-1" }}
        items={[
          { seq: 1, type: "text", content: "Cleanup done. Starting tests:" },
          { seq: 2, type: "text", content: "Now adding the Feishu row:" },
          { seq: 3, type: "text", content: "Now the version bump:" },
        ]}
        agentName="【Chores|Opus5】Multica Helper"
      />,
    );

    expect(screen.getAllByTestId("rich-content")).toHaveLength(3);
    expect(screen.getAllByText("【Chores|Opus5】Multica Helper")).toHaveLength(1);
    expect(screen.getAllByTestId("actor-avatar")).toHaveLength(1);
  });

  // A facet is only readable if you can see what it selects. Tool facets always
  // could — their rows print the tool name — but prose rows carried no kind
  // mark at all, so "Agent" in the menu pointed at nothing.
  it("anchors each filter facet to the glyph its rows carry", () => {
    renderDialog([
      { seq: 1, type: "text", content: "Committing now:" },
      { seq: 2, type: "tool_use", tool: "Bash", input: { command: "git commit" } },
    ]);

    const agentFacet = screen.getByRole("menuitemcheckbox", { name: "Agent" });
    expect(agentFacet.querySelector(".lucide-bot")).not.toBeNull();

    const proseRow = screen.getByTestId("rich-content").closest(".group");
    expect(proseRow?.querySelector(".lucide-bot")).not.toBeNull();
  });

  it("names a tool facet the way its rows do, keeping the prefix in the key", () => {
    renderDialog([{ seq: 1, type: "tool_use", tool: "Bash", input: { command: "ls" } }]);

    expect(screen.getByRole("menuitemcheckbox", { name: "Bash" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitemcheckbox", { name: "tool:Bash" })).toBeNull();

    // The label changed; the persisted facet key did not.
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Bash" }));
    expect(useTranscriptViewStore.getState().selectedFilterKeys).toEqual(["tool:Bash"]);
  });

  it("folds a call and its result into one step instead of two rows", () => {
    renderDialog([
      { seq: 1, type: "tool_use", tool: "Bash", input: { command: "ls" } },
      { seq: 2, type: "tool_result", tool: "Bash", output: "total 0" },
    ]);

    // One row for the call, and the result body is not in the list at all.
    expect(screen.getAllByRole("button", { name: /^Bash/ })).toHaveLength(1);
    expect(screen.queryByText("total 0")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Bash/ }));
    expect(screen.getByText("total 0")).toBeInTheDocument();
  });

  it("keeps a screenshot out of the list and renders it as an image", () => {
    const output = JSON.stringify([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
    ]);
    renderDialog([
      { seq: 1, type: "tool_use", tool: "Bash", input: { command: "screenshot" } },
      { seq: 2, type: "tool_result", tool: "Bash", output },
    ]);

    // The old surface printed the whole base64 payload into the row.
    expect(screen.queryByText(/iVBORw0KGgo/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /screenshot/ }));

    expect(screen.getByRole("img", { name: "Image" })).toHaveAttribute(
      "src",
      "data:image/png;base64,iVBORw0KGgo=",
    );
  });

  it("folds consecutive same-tool calls into one group that expands", () => {
    renderDialog([
      { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "/a.ts" } },
      { seq: 2, type: "tool_result", tool: "Read", output: "a" },
      { seq: 3, type: "tool_use", tool: "Read", input: { file_path: "/b.ts" } },
      { seq: 4, type: "tool_result", tool: "Read", output: "b" },
      { seq: 5, type: "tool_use", tool: "Read", input: { file_path: "/c.ts" } },
      { seq: 6, type: "tool_result", tool: "Read", output: "c" },
    ]);

    // The folded row still names what it touched first — "Read · 3 calls"
    // alone would hide the only detail that makes a group scannable.
    const group = screen.getByRole("button", { name: /\/a\.ts.*3 calls/ });
    expect(screen.queryByText("/c.ts")).not.toBeInTheDocument();

    fireEvent.click(group);

    expect(screen.getByText("/c.ts")).toBeInTheDocument();
  });

  it("narrows the list to steps matching the search", () => {
    renderDialog();

    fireEvent.change(screen.getByLabelText("Search this run…"), {
      target: { value: "pnpm" },
    });

    expect(screen.getByRole("button", { name: /pnpm test/ })).toBeInTheDocument();
    expect(screen.queryByTestId("rich-content")).not.toBeInTheDocument();
    expect(screen.getByText("1 of 3 steps")).toBeInTheDocument();
  });

  it("hides the timeline for a run too short for it to say anything", () => {
    renderDialog();

    expect(screen.queryByText("Model")).not.toBeInTheDocument();
    expect(screen.queryByText("Tools")).not.toBeInTheDocument();
  });

  it("shows model and tool lanes once a run is long enough to have spent time", () => {
    const at = (seconds: number) =>
      new Date(Date.parse("2026-06-08T08:00:00Z") + seconds * 1000).toISOString();
    const longRun: TimelineItem[] = [];
    for (let i = 0; i < 8; i++) {
      longRun.push(
        { seq: i * 2 + 1, type: "tool_use", tool: "Bash", input: { command: `step ${i}` }, created_at: at(i * 40) },
        { seq: i * 2 + 2, type: "tool_result", tool: "Bash", output: "ok", created_at: at(i * 40 + 20) },
      );
    }

    renderDialog(longRun, {
      task: { ...baseTask, started_at: at(0), completed_at: at(320) },
    });

    expect(screen.getByText("Model")).toBeInTheDocument();
    expect(screen.getByText("Tools")).toBeInTheDocument();
  });

  it("copies RFC 3339 timestamps before event labels", async () => {
    renderDialog([
      {
        seq: 1,
        type: "text",
        content: "Agent summary\nAgent hidden detail",
        created_at: "2026-06-08T08:00:00+08:00",
      },
      {
        seq: 2,
        type: "thinking",
        content: "Thinking summary",
        created_at: "2026-06-08T08:00:05.123Z",
      },
    ]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy all" }));
    });

    // Full body (not the truncated summary) with the RFC 3339 prefix, events
    // separated by a blank line.
    expect(copyTextMock).toHaveBeenCalledWith(
      [
        "[2026-06-08T00:00:00.000Z] [Agent] Agent summary\nAgent hidden detail",
        "[2026-06-08T08:00:05.123Z] [Thinking] Thinking summary",
      ].join("\n\n"),
    );
  });

  it("keeps older events without a valid timestamp copyable", async () => {
    renderDialog([
      {
        seq: 1,
        type: "text",
        content: "Missing timestamp",
      },
      {
        seq: 2,
        type: "error",
        content: "Invalid timestamp",
        created_at: "not-a-date",
      },
    ]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy all" }));
    });

    expect(copyTextMock).toHaveBeenCalledWith(
      ["[Agent] Missing timestamp", "[Error] Invalid timestamp"].join("\n\n"),
    );
  });

  it("cancels copy feedback timers when the dialog unmounts", async () => {
    vi.useFakeTimers();
    try {
      const { unmount } = renderDialog();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy all" }));
        await Promise.resolve();
      });
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      unmount();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("renders a file edit as a diff instead of escaped JSON strings", () => {
    const { container } = renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Edit",
        input: {
          file_path: "/repo/src/counter.rs",
          old_string: "pub count: u32,",
          new_string: "pub count: u32,\npub total: u64,",
        },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    // Changed lines read as diff rows. Text is asserted on the row, not on a
    // leaf node: syntax highlighting splits a line across `hljs-*` spans.
    const rowText = (selector: string) =>
      Array.from(container.querySelectorAll(selector)).map((el) => el.textContent?.trim());
    // The first line is unchanged, so it is context; only the second is added.
    expect(rowText(".bg-success\\/10")).toEqual(["+ pub total: u64,"]);
    expect(rowText(".bg-destructive\\/10")).toEqual([]);
    expect(container.querySelector("pre")?.textContent).toContain("pub count: u32,");
    // ...and the raw JSON keys are gone from the surface.
    expect(screen.queryByText(/"new_string"/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\\n/)).not.toBeInTheDocument();
  });

  it("highlights diff rows using the grammar for the file extension", () => {
    const { container } = renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Edit",
        input: {
          file_path: "/repo/src/lib.rs",
          old_string: "let a = 1;",
          new_string: "let b = 2;",
        },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    // `let` is a Rust keyword, so the highlighter must have marked it up.
    expect(container.querySelector(".hljs-keyword")?.textContent).toBe("let");
  });

  it("carries the scope class the hljs palette is defined under", () => {
    // The palette lives in editor/styles/code.css, scoped to the editor surface
    // and this class. Without it the spans render but stay uncoloured.
    const { container } = renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "/repo/src/lib.rs", old_string: "let a = 1;", new_string: "let b = 2;" },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    expect(container.querySelector("pre")?.className).toContain("transcript-code");
    const css = readFileSync("editor/styles/code.css", "utf8");
    expect(css).toContain(".transcript-code");
  });

  it("leaves an unknown extension unhighlighted rather than guessing", () => {
    const { container } = renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "/repo/NOTES", old_string: "let a = 1;", new_string: "let b = 2;" },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    expect(container.querySelector(".hljs-keyword")).toBeNull();
    expect(container.textContent).toContain("let b = 2;");
  });

  it("unwraps a JSON-encoded tool result so it reads as terminal output", () => {
    renderDialog([
      {
        seq: 1,
        type: "tool_result",
        tool: "Bash",
        output: '"total 0\\ndrwxr-xr-x  2 user  staff"',
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Bash/ }));

    expect(
      screen.getByText("total 0\ndrwxr-xr-x  2 user  staff", {
        selector: "pre",
        // Keep the newline and column spacing the unwrap is meant to restore.
        normalizer: (text) => text,
      }),
    ).toBeInTheDocument();
  });
  it("shows a whole-file write as plain content with a line count", () => {
    const { container } = renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Write",
        input: { file_path: "/f.rs", content: "alpha\nbeta" },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Write/ }));

    // The outcome row reports "+2" as well, so scope this to the inspector.
    expect(within(screen.getByRole("complementary")).getByText("+2")).toBeInTheDocument();
    // Plain content: no per-line + gutter and no diff tinting.
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toBe("alpha\nbeta");
    expect(container.querySelector(".bg-success\\/10")).toBeNull();
  });

  it("clamps a long body behind the show-all affordance", () => {
    const content = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const { container } = renderDialog([
      { seq: 1, type: "tool_use", tool: "Write", input: { file_path: "/f.rs", content } },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Write/ }));

    const pre = container.querySelector("pre");
    expect(pre?.className).toContain("max-h-52");
    expect(pre?.className).toContain("overflow-hidden");
    expect(screen.getByRole("button", { name: "Show all" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(container.querySelector("pre")?.className).not.toContain("max-h-52");
  });

  it("does not clamp a short diff", () => {
    renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "/f.rs", old_string: "a", new_string: "b" },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));

    expect(screen.queryByRole("button", { name: "Show all" })).not.toBeInTheDocument();
  });

  // The run-details provider row used to carry its own name map. Pointing it at
  // the shared runtime formatter is right for every provider except Claude,
  // whose runtime-list name is "Claude" while this diagnostic row has always
  // said "Claude Code" — and whose legacy `claude-code` slug title-cases into
  // "Claude-code". Both aliases are pinned here so the next cleanup keeps them.
  it.each([
    ["claude", "Claude Code"],
    ["claude-code", "Claude Code"],
    // Everything outside the alias table defers to the shared runtime
    // formatter, so a new provider needs no edit here.
    ["omp", "Oh-My-Pi"],
  ])("names a %s run %s in the run details", async (provider, expected) => {
    const user = userEvent.setup();
    vi.mocked(api.listRuntimes).mockResolvedValue([runtimeFor(provider)]);

    renderDialog(items, { task: { ...baseTask, runtime_id: "runtime-1" } });

    await user.click(await screen.findByRole("button", { name: "Run details" }));
    expect(await screen.findByText(expected)).toBeInTheDocument();
  });
});

describe("AgentTranscriptDialog — work directory handoff", () => {
  it("shows and copies the durable project directory after worktree cleanup", async () => {
    renderDialog(items, {
      task: {
        ...baseTask,
        work_dir: "/managed/task/worktree",
        relative_work_dir: "workspace/task/worktree",
        durable_work_dir: "/Users/dev/project",
        relative_durable_work_dir: "project",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByText("Project directory")).toBeInTheDocument();
    expect(screen.getByText("project")).toBeInTheDocument();

    await userEvent.click(screen.getByTitle("Copy project directory"));
    expect(copyTextMock).toHaveBeenCalledWith("/Users/dev/project");
  });

  it("keeps a live task on its actual workdir", async () => {
    renderDialog(items, {
      task: {
        ...liveTask,
        work_dir: "/managed/task/worktree",
        relative_work_dir: "workspace/task/worktree",
        durable_work_dir: "/Users/dev/project",
        relative_durable_work_dir: "project",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByText("Workdir")).toBeInTheDocument();
    expect(screen.getByText("workspace/task/worktree")).toBeInTheDocument();

    await userEvent.click(screen.getByTitle("Copy working directory"));
    expect(copyTextMock).toHaveBeenCalledWith("/managed/task/worktree");
  });

  it("keeps a failed-but-preserved task on its worktree", async () => {
    renderDialog(items, {
      task: {
        ...baseTask,
        status: "failed",
        work_dir: "/managed/preserved/worktree",
        relative_work_dir: "workspace/task/worktree",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByText("Workdir")).toBeInTheDocument();
    expect(screen.getByText("workspace/task/worktree")).toBeInTheDocument();

    await userEvent.click(screen.getByTitle("Copy working directory"));
    expect(copyTextMock).toHaveBeenCalledWith("/managed/preserved/worktree");
  });
});

// A worktree-mode run never touches the user's working copy: the branch is the
// only pointer to what it produced. Showing it in Run details is what makes the
// result findable — including for a run that failed partway, which still
// commits whatever the agent had done.
describe("AgentTranscriptDialog — delivered branch", () => {
  it("shows the branch and copies it", async () => {
    renderDialog(items, {
      task: { ...baseTask, branch_name: "agent/j/abc12345" },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));

    // Also shown as a produced artifact in the outcome row, hence getAllByText.
    expect(screen.getAllByText("agent/j/abc12345").length).toBeGreaterThan(0);

    await userEvent.click(screen.getByTitle("Copy branch name"));
    expect(copyTextMock).toHaveBeenCalledWith("agent/j/abc12345");
  });

  it("renders nothing for tasks that delivered no branch", async () => {
    renderDialog(items, { task: { ...baseTask, branch_name: undefined } });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));

    expect(screen.queryByTitle("Copy branch name")).not.toBeInTheDocument();
  });
});

// A server-cancelled run (worktree claim gate, preserved-work delivery) must
// explain itself: the localized reason rides the status badge and heads the
// "Reason" row in Run details, while the raw persisted diagnostic sits under
// its own "Technical details" heading. A user's own cancel stays a plain
// "Cancelled" — they know why they clicked.
describe("AgentTranscriptDialog — cancel reason", () => {
  const gateError = "worktree mode needs daemon version 0.4.24 or newer on that machine";

  it("labels a server-cancelled run and surfaces the persisted reason", async () => {
    renderDialog(items, {
      task: {
        ...baseTask,
        status: "cancelled",
        error: gateError,
        failure_reason: "local_directory_error",
      },
    });

    expect(screen.getByText(/Local directory error/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));
    expect(screen.getByText(gateError)).toBeInTheDocument();
  });

  it("renders a server cancellation reason in the active locale", () => {
    renderDialog(items, {
      locale: "zh-Hans",
      task: {
        ...baseTask,
        status: "cancelled",
        error: gateError,
        failure_reason: "local_directory_error",
      },
    });

    expect(screen.getByText(/本地目录出错/)).toBeInTheDocument();
    expect(
      screen.queryByText(/Local directory error/),
    ).not.toBeInTheDocument();
  });

  it("keeps a user-initiated cancel a plain Cancelled", () => {
    renderDialog(items, {
      task: { ...baseTask, status: "cancelled", error: null },
    });

    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.queryByText(/Local directory error/)).not.toBeInTheDocument();
  });

  // #7411: the status badge used to carry the raw English error as its
  // `title`. Hovering a translated pill and getting English prose (with an
  // absolute path in it) is exactly the leak this issue reported.
  it("keeps the raw diagnostic off the status badge tooltip", () => {
    renderDialog(items, {
      locale: "zh-Hans",
      task: {
        ...baseTask,
        status: "cancelled",
        error: gateError,
        failure_reason: "local_directory_error",
      },
    });

    expect(screen.queryByTitle(gateError)).not.toBeInTheDocument();
  });
});

// The two audiences of a failure, kept apart in Run details: the localized
// reason answers "what happened" for the person who ran the task, the raw
// persisted text answers "what exactly did the runner say" for whoever
// debugs it. Merging them is what made #7411 unfixable by translation alone.
describe("AgentTranscriptDialog — reason vs raw diagnostics", () => {
  const rawError =
    "opencode stream ended on an empty step (no text, no tool call, no reported usage)";

  it("heads the localized reason and the raw text with different labels", async () => {
    renderDialog(items, {
      task: {
        ...baseTask,
        status: "failed",
        error: rawError,
        failure_reason: "agent_error.provider_network",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));

    expect(screen.getByText("Reason")).toBeInTheDocument();
    expect(screen.getByText("Network error reaching provider")).toBeInTheDocument();
    expect(screen.getByText("Technical details")).toBeInTheDocument();
    expect(screen.getByText(rawError)).toBeInTheDocument();
  });

  it("translates both headings and the reason, leaving the raw text verbatim", async () => {
    renderDialog(items, {
      locale: "zh-Hans",
      task: {
        ...baseTask,
        status: "failed",
        error: rawError,
        failure_reason: "agent_error.provider_network",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "运行详情" }));

    expect(screen.getByText("原始诊断")).toBeInTheDocument();
    expect(screen.queryByText("Technical details")).not.toBeInTheDocument();
    // The diagnostic itself is not translated — it is the runner's own output.
    // Keeping it readable is the point; presenting it as the reason is not.
    expect(screen.getByText(rawError)).toBeInTheDocument();
  });

  it("shows no diagnostics section for a run that persisted no error", async () => {
    renderDialog(items, {
      task: { ...baseTask, status: "completed", error: null },
    });

    await userEvent.click(screen.getByRole("button", { name: "Run details" }));

    expect(screen.queryByText("Technical details")).not.toBeInTheDocument();
    expect(screen.queryByText("Reason")).not.toBeInTheDocument();
  });
});

describe("AgentTranscriptDialog — failure auto-focus, shortcuts & embedded mode", () => {
  const failedItems: TimelineItem[] = [
    {
      seq: 1,
      type: "tool_use",
      tool: "Read",
      input: { file_path: "src/app.ts" },
      created_at: "2026-12-15T10:00:00Z",
    },
    {
      seq: 2,
      type: "tool_result",
      tool: "Read",
      output: "const x = 1;",
      created_at: "2026-12-15T10:00:01Z",
    },
    {
      seq: 3,
      type: "tool_use",
      tool: "Bash",
      input: { command: "pnpm test" },
      created_at: "2026-12-15T10:00:02Z",
    },
    {
      seq: 4,
      type: "tool_result",
      tool: "Bash",
      output: "Error: assertion failed\nexit status 1",
      created_at: "2026-12-15T10:00:05Z",
    },
  ];

  it("auto-focuses the root-cause failing step when opening a failed run and closes inspector first on Escape", async () => {
    const onOpenChange = vi.fn();
    renderWithI18n(
      <AgentTranscriptDialog
        open
        onOpenChange={onOpenChange}
        task={{ ...baseTask, status: "failed" }}
        items={failedItems}
        agentName="Claude"
      />,
    );

    // Root-cause Bash step is automatically selected in the inspector
    expect(await screen.findByRole("button", { name: "Close details" })).toBeInTheDocument();

    // First Escape closes the inspector without closing the dialog
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Close details" })).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Pressing 'f' toggles changes & commands only, hiding the Read step
    fireEvent.keyDown(window, { key: "f" });
    expect(screen.getByText("1 of 2 steps")).toBeInTheDocument();

    // Pressing 'e' jumps straight back to the failing Bash step
    fireEvent.keyDown(window, { key: "e" });
    expect(await screen.findByRole("button", { name: "Close details" })).toBeInTheDocument();
  });

  it("renders inline without a dialog wrapper when embedded is true", () => {
    const onBack = vi.fn();
    renderWithI18n(
      <AgentTranscriptDialog
        open
        onOpenChange={vi.fn()}
        task={baseTask}
        items={failedItems}
        agentName="Claude"
        embedded
        onBack={onBack}
      />,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const backButton = screen.getByRole("button", { name: "Back" });
    fireEvent.click(backButton);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("findRootCauseStepSeq prefers explicit error steps over failing tool output", () => {
    expect(
      findRootCauseStepSeq([
        {
          kind: "call",
          seq: 1,
          tool: "Bash",
          call: { seq: 1, type: "tool_use", tool: "Bash", input: { command: "test" } },
          result: { seq: 2, type: "tool_result", output: "exit status 1" },
        },
        {
          kind: "error",
          seq: 5,
          item: { seq: 5, type: "error", content: "Process crashed" },
        },
      ]),
    ).toBe(5);
  });
});

describe("AgentTranscriptDialog — audit remediations", () => {
  it("localizes thinking, agent, and error filter facets in zh-Hans", () => {
    renderDialog(
      [
        { seq: 1, type: "text", content: "已完成修改" },
        { seq: 2, type: "thinking", content: "**检查代码**" },
        { seq: 3, type: "error", content: "执行失败" },
      ],
      { locale: "zh-Hans" },
    );

    expect(screen.getByRole("menuitemcheckbox", { name: "智能体" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemcheckbox", { name: "思考" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemcheckbox", { name: "错误" })).toBeInTheDocument();
  });

  it("strips inline markdown from thinking row summaries and renders thinking inspector with RichContent", () => {
    renderDialog([
      {
        seq: 1,
        type: "thinking",
        content: "### **Checking `src/app.ts`**\n\nDetailed reasoning paragraph.",
      },
    ]);

    const thinkingRow = screen.getByRole("button", { name: /Checking src\/app\.ts/ });
    expect(thinkingRow).toBeInTheDocument();
    expect(thinkingRow.textContent).not.toContain("**");
    expect(thinkingRow.textContent).not.toContain("###");

    fireEvent.click(thinkingRow);

    const inspector = screen.getByRole("complementary", { name: "Step details" });
    expect(within(inspector).getByTestId("rich-content")).toHaveTextContent(
      "Detailed reasoning paragraph.",
    );
    expect(inspector.querySelector("pre")).toBeNull();

    // Mobile back button closes the inspector cleanly.
    fireEvent.click(within(inspector).getByRole("button", { name: "Back to steps" }));
    expect(screen.queryByRole("complementary", { name: "Step details" })).not.toBeInTheDocument();
  });

  it("turns outcome file and command chips into mutually exclusive interactive filters synced with focusChangesOnly", () => {
    renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Read",
        input: { file_path: "src/read.ts" },
      },
      {
        seq: 2,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "src/edit.ts", old_string: "a", new_string: "b" },
      },
      {
        seq: 3,
        type: "tool_use",
        tool: "Bash",
        input: { command: "pnpm test" },
      },
    ]);

    const filesChip = screen.getByRole("button", { name: /1 file/ });
    const commandsChip = screen.getByRole("button", { name: /1 command/ });
    const focusToggle = screen.getByRole("button", { name: "Changes & commands" });

    // Filter to file writes
    fireEvent.click(filesChip);
    expect(filesChip).toHaveAttribute("aria-pressed", "true");
    expect(commandsChip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("1 of 3 steps")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /src\/edit\.ts/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pnpm test/ })).not.toBeInTheDocument();

    // Switch to commands
    fireEvent.click(commandsChip);
    expect(filesChip).toHaveAttribute("aria-pressed", "false");
    expect(commandsChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /pnpm test/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /src\/edit\.ts/ })).not.toBeInTheDocument();

    // Enabling focusChangesOnly clears the outcome chip
    fireEvent.click(focusToggle);
    expect(focusToggle).toHaveAttribute("aria-pressed", "true");
    expect(commandsChip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("2 of 3 steps")).toBeInTheDocument();

    // Clicking filesChip again clears focusChangesOnly
    fireEvent.click(filesChip);
    expect(focusToggle).toHaveAttribute("aria-pressed", "false");
    expect(filesChip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 of 3 steps")).toBeInTheDocument();

    // Clicking the active filesChip clears all narrowing
    fireEvent.click(filesChip);
    expect(filesChip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("3 steps")).toBeInTheDocument();
  });

  it("formats sub-100ms tool durations as <0.1s rather than 0.0s", () => {
    renderDialog([
      {
        seq: 1,
        type: "tool_use",
        tool: "Read",
        input: { file_path: "src/fast.ts" },
        created_at: "2026-06-08T08:00:00.000Z",
      },
      {
        seq: 2,
        type: "tool_result",
        tool: "Read",
        output: "ok",
        created_at: "2026-06-08T08:00:00.000Z",
      },
    ]);

    expect(screen.getByText("<0.1s")).toBeInTheDocument();
    expect(screen.queryByText("0.0s")).not.toBeInTheDocument();
  });

  it("scopes keyboard shortcuts out of open menus and outside embedded containers, and hides error shortcut hint when no errors exist", () => {
    const { container } = renderWithI18n(
      <div>
        <button type="button" data-testid="outside-embedded">
          Outside pane
        </button>
        <div role="menu">
          <button type="button" role="menuitem">
            Menu option
          </button>
        </div>
        <AgentTranscriptDialog
          open
          onOpenChange={vi.fn()}
          task={baseTask}
          items={[
            { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "a.ts" } },
            { seq: 2, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
          ]}
          agentName="Claude"
          embedded
        />
      </div>,
    );

    // Zero error steps -> footer omits `e Errors` hint
    expect(screen.getByText("j/k Navigate · / Search · f Changes & commands · Esc Close")).toBeInTheDocument();

    // Key pressed outside embedded container must not toggle filter
    const outsideBtn = screen.getByTestId("outside-embedded");
    fireEvent.keyDown(outsideBtn, { key: "f" });
    expect(screen.getByText("2 steps")).toBeInTheDocument();

    // Key pressed inside an open menu must not toggle filter
    const menuItem = screen.getByRole("menuitem", { name: "Menu option" });
    fireEvent.keyDown(menuItem, { key: "f" });
    expect(screen.getByText("2 steps")).toBeInTheDocument();

    // Key pressed inside the embedded transcript container works normally
    const stepBtn = container.querySelector('button[type="button"][aria-pressed]');
    expect(stepBtn).not.toBeNull();
    fireEvent.keyDown(stepBtn!, { key: "f" });
    expect(screen.getByText("1 of 2 steps")).toBeInTheDocument();
  });

  it("expands a collapsed group and marks the child aria-current when seeking from the timeline", () => {
    const at = (seconds: number) =>
      new Date(Date.parse("2026-06-08T08:00:00Z") + seconds * 1000).toISOString();
    const groupedRun: TimelineItem[] = [
      // 3 consecutive Reads -> folded into a GroupRow at 10s..50s
      { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "/a.ts" }, created_at: at(10) },
      { seq: 2, type: "tool_result", tool: "Read", output: "a", created_at: at(20) },
      { seq: 3, type: "tool_use", tool: "Read", input: { file_path: "/b.ts" }, created_at: at(30) },
      { seq: 4, type: "tool_result", tool: "Read", output: "b", created_at: at(40) },
      { seq: 5, type: "tool_use", tool: "Read", input: { file_path: "/c.ts" }, created_at: at(50) },
      { seq: 6, type: "tool_result", tool: "Read", output: "c", created_at: at(60) },
      // Extra calls to clear TIMELINE_MIN_STEPS (8) and TIMELINE_MIN_MS (60s)
      ...Array.from({ length: 5 }, (_, i) => [
        {
          seq: 10 + i * 2,
          type: "tool_use" as const,
          tool: "Bash",
          input: { command: `cmd ${i}` },
          created_at: at(100 + i * 20),
        },
        {
          seq: 11 + i * 2,
          type: "tool_result" as const,
          tool: "Bash",
          output: "ok",
          created_at: at(110 + i * 20),
        },
      ]).flat(),
    ];

    renderDialog(groupedRun, {
      task: { ...baseTask, started_at: at(0), completed_at: at(200) },
    });

    // Group is initially collapsed; /b.ts is hidden.
    expect(screen.queryByText("/b.ts")).not.toBeInTheDocument();

    const toolSlider = screen.getByRole("slider", { name: /^Tools / });
    Object.defineProperty(toolSlider, "getBoundingClientRect", {
      value: () => ({ left: 0, width: 200, top: 0, height: 24, right: 200, bottom: 24 }),
    });
    // 35s / 200s = 0.175 -> clientX = 35 -> snaps to the 30s segment (/b.ts)
    fireEvent.click(toolSlider, { clientX: 35 });

    const revealedChild = screen.getByRole("button", { name: /\/b\.ts/ });
    expect(revealedChild).toBeInTheDocument();
    expect(revealedChild).toHaveAttribute("aria-current", "true");
  });

  it("handles shortcuts when the modal dialog popup itself has focus, and yields when a nested dialog sits above it", () => {
    renderDialog([
      { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "a.ts" } },
      { seq: 2, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
    ]);

    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "f" });
    expect(screen.getByText("1 of 2 steps")).toBeInTheDocument();

    // A stacked child dialog above the transcript suppresses top-level shortcuts.
    const nestedDialog = document.createElement("div");
    nestedDialog.setAttribute("role", "dialog");
    document.body.appendChild(nestedDialog);
    try {
      fireEvent.keyDown(window, { key: "f" });
      expect(screen.getByText("1 of 2 steps")).toBeInTheDocument();
    } finally {
      nestedDialog.remove();
    }
  });

  it("renders a neutral cancelled context strip only when a persisted cancel reason exists", () => {
    const { unmount } = renderDialog(
      [{ seq: 1, type: "text", content: "partial output" }],
      {
        task: {
          ...baseTask,
          status: "cancelled",
          failure_reason: "local_directory_error",
          error: "worktree missing",
        },
      },
    );

    const statusStrip = screen.getByRole("status");
    expect(statusStrip).toHaveTextContent(/Local directory error/);
    unmount();

    renderDialog([{ seq: 1, type: "text", content: "partial output" }], {
      task: { ...baseTask, status: "cancelled", failure_reason: undefined, error: null },
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("moves focus into StepInspector on mobile overlay open and restores focus to the step button on close", async () => {
    const user = userEvent.setup();
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === "(max-width: 767px)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      renderDialog([
        { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "src/first.ts" } },
        { seq: 2, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
      ]);

      const stepButton = screen.getByRole("button", { name: /src\/first\.ts/ });
      await user.click(stepButton);

      const inspector = screen.getByRole("complementary", { name: "Step details" });
      expect(inspector).toHaveAttribute("tabindex", "-1");
      const backButton = within(inspector).getByRole("button", { name: "Back to steps" });
      expect(document.activeElement).toBe(backButton);

      await user.click(backButton);
      expect(screen.queryByRole("complementary", { name: "Step details" })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(stepButton);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("keeps desktop j/k keyboard navigation from stealing focus into StepInspector", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      renderDialog([
        { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "src/first.ts" } },
        { seq: 2, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
      ]);

      const firstStep = screen.getByRole("button", { name: /src\/first\.ts/ });
      firstStep.focus();
      expect(document.activeElement).toBe(firstStep);

      fireEvent.keyDown(firstStep, { key: "j" });
      const inspector = screen.getByRole("complementary", { name: "Step details" });
      expect(inspector).toBeInTheDocument();
      expect(document.activeElement).toBe(firstStep);

      fireEvent.keyDown(firstStep, { key: "j" });
      expect(within(inspector).getByText("Bash")).toBeInTheDocument();
      expect(document.activeElement).toBe(firstStep);

      fireEvent.keyDown(firstStep, { key: "k" });
      expect(within(inspector).getByText("Read")).toBeInTheDocument();
      expect(document.activeElement).toBe(firstStep);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("applies pointer-coarse 44px touch targets and inset focus-visible rings to toolbar controls and step/group rows", () => {
    renderDialog([
      { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "src/a.ts" } },
      { seq: 2, type: "tool_use", tool: "Read", input: { file_path: "src/b.ts" } },
      { seq: 3, type: "tool_use", tool: "Read", input: { file_path: "src/c.ts" } },
      { seq: 4, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
    ]);

    const focusToggle = screen.getByRole("button", { name: "Changes & commands" });
    const filterTrigger = screen.getByRole("button", { name: "Filter" });
    const moreTrigger = screen.getByRole("button", { name: "More" });

    expect(focusToggle).toHaveClass("pointer-coarse:min-h-11", "pointer-coarse:min-w-11");
    expect(filterTrigger).toHaveClass("pointer-coarse:min-h-11", "pointer-coarse:min-w-11");
    expect(moreTrigger).toHaveClass("pointer-coarse:size-11");

    const insetFocusClasses = [
      "focus-visible:outline-none",
      "focus-visible:ring-3",
      "focus-visible:ring-inset",
      "focus-visible:ring-ring/50",
    ];

    const stepRow = screen.getByRole("button", { name: /pnpm test/ });
    expect(stepRow).toHaveClass("pointer-coarse:min-h-11", ...insetFocusClasses);

    const groupHeader = screen.getByRole("button", { name: /3 calls/ });
    expect(groupHeader).toHaveClass("pointer-coarse:min-h-11", ...insetFocusClasses);

    fireEvent.click(groupHeader);
    const nestedChild = screen.getByRole("button", { name: /src\/b\.ts/ });
    expect(nestedChild).toHaveClass("pointer-coarse:min-h-11", ...insetFocusClasses);
  });

  it("preserves original opener across mobile step switches, falls back to dialog container when virtualized out, and never steals external focus on task switch", async () => {
    const user = userEvent.setup();
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === "(max-width: 767px)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const items: TimelineItem[] = [
        { seq: 1, type: "tool_use", tool: "Read", input: { file_path: "src/first.ts" } },
        { seq: 2, type: "tool_use", tool: "Bash", input: { command: "pnpm test" } },
      ];
      const { unmount } = renderDialog(items);

      // 1. Switching step A -> step B while inspector stays open preserves step A as opener,
      //    and closing via Escape restores focus to step A (not the unmounted back button).
      const firstStep = screen.getByRole("button", { name: /src\/first\.ts/ });
      await user.click(firstStep);
      const inspector = screen.getByRole("complementary", { name: "Step details" });
      const backBtn = within(inspector).getByRole("button", { name: "Back to steps" });
      expect(document.activeElement).toBe(backBtn);

      fireEvent.keyDown(backBtn, { key: "j" });
      expect(within(inspector).getByText("Bash")).toBeInTheDocument();

      fireEvent.keyDown(backBtn, { key: "Escape" });
      expect(screen.queryByRole("complementary", { name: "Step details" })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(firstStep);

      // 2. When the original opener row has been detached (virtualized out) before close,
      //    focus lands safely inside the dialog container rather than stranding on body.
      await user.click(firstStep);
      const closeBtn = within(screen.getByRole("complementary", { name: "Step details" })).getByRole(
        "button",
        { name: "Close details" },
      );
      firstStep.remove();
      await user.click(closeBtn);
      expect(screen.queryByRole("complementary", { name: "Step details" })).not.toBeInTheDocument();
      expect(document.activeElement).not.toBe(document.body);
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
      unmount();

      // 3. Switching task.id in embedded mode after focus moved to an external control
      //    must not steal focus back into the transcript panel.
      const { rerender } = renderWithI18n(
        <div>
          <button type="button" data-testid="other-task-btn">
            Other task
          </button>
          <AgentTranscriptDialog
            open
            onOpenChange={vi.fn()}
            task={{ ...baseTask, id: "task-1" }}
            items={items}
            agentName="Claude"
            embedded
          />
        </div>,
      );

      // Open via j while focus is on a persistent toolbar control (focusToggle)
      const focusToggle = screen.getByRole("button", { name: "Changes & commands" });
      focusToggle.focus();
      fireEvent.keyDown(focusToggle, { key: "j" });
      expect(screen.getByRole("complementary", { name: "Step details" })).toBeInTheDocument();

      // Move focus to external task button and switch task.id
      const otherTaskBtn = screen.getByTestId("other-task-btn");
      otherTaskBtn.focus();
      expect(document.activeElement).toBe(otherTaskBtn);

      rerender(
        <div>
          <button type="button" data-testid="other-task-btn">
            Other task
          </button>
          <AgentTranscriptDialog
            open
            onOpenChange={vi.fn()}
            task={{ ...baseTask, id: "task-2" }}
            items={items}
            agentName="Claude"
            embedded
          />
        </div>,
      );

      expect(screen.queryByRole("complementary", { name: "Step details" })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(otherTaskBtn);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
