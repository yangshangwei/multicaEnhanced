import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError } from "@multica/core/api";
import { registerLocalSourceCodeAdapter, useSourceCodeStore, type LocalSourceCodeAdapter } from "@multica/core/source-code";
import type { ProjectResource, SourceFileContent, SourceInspection } from "@multica/core/types";
import type { LocalDaemonStatus } from "../platform/use-local-daemon-status";
import { renderWithI18n } from "../test/i18n";
import { SourceCodeWorkspace, type SourceCodeWorkspaceProps } from "./source-code-workspace";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/api")>(),
  api: { inspectProjectResourceCode: vi.fn() },
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws", slug: "acme" }),
  };
});
vi.mock("@multica/core/runtimes", () => ({
  runtimeListOptions: () => ({ queryKey: ["runtimes"], queryFn: async () => [] }),
}));
const daemon = vi.hoisted((): LocalDaemonStatus => ({ daemonId: "device", running: true, deviceName: "Studio", state: "running", available: true }));
vi.mock("../platform/use-local-daemon-status", () => ({
  useLocalDaemonStatus: () => daemon,
}));
vi.mock("../navigation", () => ({ AppLink: "a" }));

const resource: ProjectResource = {
  id: "resource", workspace_id: "ws", project_id: "project", resource_type: "local_directory",
  resource_ref: { local_path: "/home/work", daemon_id: "device" }, label: null, position: 0,
  created_at: "2026-12-16T14:00:00Z", created_by: null,
};
const remote: ProjectResource = {
  ...resource, id: "remote", resource_type: "github_repo", resource_ref: { url: "https://github.com/acme/demo" },
};
const inspection: SourceInspection = {
  resource_id: resource.id, kind: "local_directory", is_git_repo: true, is_parent_directory: false,
  root_name: "work", current_branch: "main", availability: "accessible", sub_repos: [],
};
const file: SourceFileContent = {
  path: "example.ts", content: "// sample\nexport function display() {}", encoding: "utf-8", line_count: 2,
  size: 38, is_binary: false, truncated: false,
};
const adapter = {
  inspect: vi.fn<LocalSourceCodeAdapter["inspect"]>(),
  tree: vi.fn<LocalSourceCodeAdapter["tree"]>(),
  search: vi.fn<LocalSourceCodeAdapter["search"]>(),
  file: vi.fn<LocalSourceCodeAdapter["file"]>(),
  branches: vi.fn<LocalSourceCodeAdapter["branches"]>(),
  commits: vi.fn<LocalSourceCodeAdapter["commits"]>(),
  diff: vi.fn<LocalSourceCodeAdapter["diff"]>(),
};
let client: QueryClient;
function workspace(props: Partial<SourceCodeWorkspaceProps> = {}) {
  return (
    <QueryClientProvider client={client}>
      <SourceCodeWorkspace projectName="Atlas" projectId="project" mode="page" scopeKey="page" sources={[resource]} {...props} />
    </QueryClientProvider>
  );
}

function mount(props?: Partial<SourceCodeWorkspaceProps>) {
  return renderWithI18n(workspace(props));
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.resetAllMocks();
  daemon.daemonId = "device";
  daemon.running = true;
  registerLocalSourceCodeAdapter(adapter);
  adapter.inspect.mockResolvedValue(inspection);
  adapter.tree.mockResolvedValue({
    path: "", entries: [{ path: "example.ts", name: "example.ts", kind: "file" }], truncated: false,
  });
  adapter.file.mockResolvedValue(file);
  adapter.branches.mockResolvedValue({ branches: [{ name: "main", is_current: true }, { name: "feature", is_current: false }] });
  adapter.commits.mockResolvedValue({ commits: [] });
});
afterEach(() => {
  cleanup();
  client.clear();
  registerLocalSourceCodeAdapter(null);
  useSourceCodeStore.setState({ scopes: {} });
});

describe("SourceCodeWorkspace", () => {
  it("links to the project page when the project has no code and no inline callback", () => {
    mount({ sources: [] });
    expect(screen.getByRole("link", { name: "Add code directory" })).toHaveAttribute("href", "/acme/projects/project");
    expect(adapter.inspect).not.toHaveBeenCalled();
  });

  it("opens the right sidebar resources via callback when the project has no code", () => {
    const onAddSource = vi.fn();
    mount({ sources: [], onAddSource });
    fireEvent.click(screen.getByRole("button", { name: "Add code directory" }));
    expect(onAddSource).toHaveBeenCalledTimes(1);
    expect(adapter.inspect).not.toHaveBeenCalled();
  });

  it("locks a directory on a different machine without reading the filesystem", async () => {
    daemon.running = false;
    mount({ sources: [{ ...resource, resource_ref: { daemon_id: "other", local_path: "/other" } }] });
    expect(await screen.findByText("This directory is on another device")).toBeVisible();
    expect(screen.queryByText("Empty directory")).toBeNull();
    expect(adapter.inspect).not.toHaveBeenCalled();
    expect(adapter.tree).not.toHaveBeenCalled();
  });

  it("keeps local directories locked on the web without a desktop bridge", async () => {
    registerLocalSourceCodeAdapter(null);
    daemon.daemonId = null;
    daemon.running = false;
    mount();
    expect(await screen.findByText("This directory is on another device")).toBeVisible();
  });

  it("waits for a verified device identity before reading from a running daemon", async () => {
    daemon.daemonId = null;
    const view = mount();
    expect(await screen.findByText(/Could not verify the local daemon session/)).toBeVisible();
    expect(adapter.inspect).not.toHaveBeenCalled();
    expect(adapter.tree).not.toHaveBeenCalled();

    daemon.daemonId = "other";
    view.rerender(workspace());
    expect(await screen.findByText("This directory is on another device")).toBeVisible();
    expect(adapter.inspect).not.toHaveBeenCalled();
  });

  it("waits for the local daemon when stopped status omits its ID and recovers after restart", async () => {
    daemon.daemonId = null;
    daemon.running = false;
    adapter.inspect.mockResolvedValueOnce({ ...inspection, availability: "error", error_code: "session_unavailable" });
    const view = mount();
    expect(await screen.findByText(/Start the daemon/)).toBeVisible();
    expect(adapter.inspect).not.toHaveBeenCalled();

    daemon.daemonId = "device";
    daemon.running = true;
    view.rerender(workspace());
    expect(await screen.findByText(/Could not verify the local daemon session/)).toBeVisible();
    expect(adapter.tree).not.toHaveBeenCalled();

    daemon.running = false;
    view.rerender(workspace());
    expect(await screen.findByText(/Start the daemon/)).toBeVisible();
    daemon.running = true;
    view.rerender(workspace());
    expect(await screen.findByRole("button", { name: "example.ts" })).toBeVisible();
    expect(adapter.inspect).toHaveBeenCalledTimes(2);
  });

  it("explains a network failure while checking the local binding", async () => {
    adapter.inspect.mockResolvedValueOnce({ ...inspection, availability: "error", error_code: "network_error" });
    mount();
    expect(await screen.findByText(/Could not connect to the server/)).toBeVisible();
    expect(adapter.tree).not.toHaveBeenCalled();
  });

  it("skips an unavailable default source and reads the first accessible repository", async () => {
    vi.mocked(api.inspectProjectResourceCode).mockRejectedValue(new ApiError("Unavailable", 403, "Forbidden"));
    mount({ sources: [remote, resource] });
    expect(await screen.findByRole("button", { name: "example.ts" })).toBeVisible();
    expect(api.inspectProjectResourceCode).toHaveBeenCalledWith("project", "remote", expect.objectContaining({ workspaceId: "ws" }));
    expect(adapter.inspect).toHaveBeenCalledOnce();
  });

  it("does not substitute a different source when the requested repository needs authorization", async () => {
    vi.mocked(api.inspectProjectResourceCode).mockRejectedValue(new ApiError("Access denied", 403, "Forbidden", { code: "remote_auth_required" }));
    mount({ sources: [remote, resource], initialSelection: { resourceId: "remote", path: "example.ts" } });
    expect(await screen.findByText("Check your GitHub app or GitLab connection access for this repository.")).toBeVisible();
    expect(adapter.inspect).not.toHaveBeenCalled();
    expect(adapter.file).not.toHaveBeenCalled();
  });

  it("offers a rescan after losing permission and shows files on recovery", async () => {
    adapter.inspect.mockResolvedValueOnce({ ...inspection, availability: "permission_denied" });
    mount();
    expect(screen.getByText("Scanning directory...")).toBeVisible();
    expect(await screen.findByText(/permission to read/)).toBeVisible();
    expect(adapter.tree).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Rescan" }));
    expect(await screen.findByRole("button", { name: "example.ts" })).toBeInTheDocument();
  });

  it("opens a repository file with syntax highlighting and links outline symbols to their lines", async () => {
    const view = mount();
    fireEvent.click(await screen.findByRole("button", { name: "example.ts" }));
    const symbol = await screen.findByTitle("Go to line 2");
    expect(symbol).toHaveTextContent("display");
    expect(view.container.querySelector("code .hljs-keyword")).toBeInTheDocument();
    fireEvent.click(symbol);
    expect(view.container.querySelector("code")?.closest(".overflow-auto")?.scrollTop).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Close example.ts" }));
    expect(screen.getByText("Select a file to view its contents")).toBeVisible();
  });

  it("fetches directories lazily and selects the subrepository before reading Git history", async () => {
    adapter.inspect.mockResolvedValue({ ...inspection, is_git_repo: false, is_parent_directory: true,
      sub_repos: [{ path: "sites/web", name: "web", current_branch: "main" }],
    });
    adapter.tree.mockResolvedValueOnce({ path: "", entries: [{ path: "sites", name: "sites", kind: "dir" }], truncated: false })
      .mockResolvedValueOnce({ path: "sites", entries: [{ path: "sites/web", name: "web", kind: "dir" }], truncated: false });
    mount();
    const sites = await screen.findByRole("button", { name: "sites" });
    expect(adapter.tree).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Branch" })).toBeNull();
    fireEvent.click(sites);
    fireEvent.click(await screen.findByTitle("sites/web"));
    fireEvent.click(await screen.findByRole("button", { name: "example.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Branch" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "feature" }));
    await waitFor(() => expect(adapter.file).toHaveBeenCalledWith(expect.objectContaining({
      subRepoPath: "sites/web", ref: "feature", path: "example.ts",
    })));
    expect(adapter.tree).toHaveBeenLastCalledWith(expect.objectContaining({ path: "", subRepoPath: "sites/web", ref: "feature" }));
  });

  it("opens the review file in the drawer and keeps the path and retry action on read failure", async () => {
    adapter.file.mockRejectedValueOnce(new Error("not_found"));
    mount({ scopeKey: "issue:123", mode: "drawer", initialSelection: { resourceId: resource.id, path: "lib/old.ts", ref: "aaaa" } });
    expect(await screen.findByText("Could not read this file")).toBeVisible();
    expect(screen.getByText("lib / old.ts")).toBeVisible();
    expect(screen.queryByText("Outline")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(adapter.file).toHaveBeenLastCalledWith(expect.objectContaining({ path: "lib/old.ts", ref: "aaaa" }));
  });

  it("keeps search, file and commit requests scoped to the selected repository", async () => {
    adapter.inspect.mockResolvedValue({ ...inspection, is_git_repo: false, is_parent_directory: true,
      sub_repos: [{ path: "repo", name: "repo" }],
    });
    adapter.search.mockResolvedValue({ query: "example", matches: [{ path: "src/example.ts", name: "example.ts", kind: "file" }], truncated: false });
    adapter.commits.mockResolvedValue({ commits: [{ sha: "abc123", short_sha: "abc", author: "dev", authored_at: "2026-12-10", message: "Update file" }] });
    mount({ initialSelection: { subRepo: "repo" } });
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "example" } });
    fireEvent.click(await screen.findByRole("button", { name: "src/example.ts" }));
    expect(adapter.search).toHaveBeenCalledWith(expect.objectContaining({ query: "example", subRepoPath: "repo" }));
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Update file/ }));
    await waitFor(() => expect(adapter.file).toHaveBeenLastCalledWith(expect.objectContaining({
      subRepoPath: "repo", ref: "abc123", path: "src/example.ts",
    })));
  });

  it("shows the selected file's actual unified diff at its requested revision", async () => {
    adapter.diff.mockResolvedValue({ repo_path: "", files: [{ path: "example.ts", status: "modified", is_binary: false,
      truncated: false, additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-previous\n+replacement\n" }] });
    mount({ initialSelection: { path: "example.ts", ref: "abc123" } });
    fireEvent.click(await screen.findByRole("button", { name: "Diff" }));
    expect(await screen.findByText("replacement")).toBeVisible();
    expect(screen.getByText("previous")).toBeVisible();
    expect(adapter.diff).toHaveBeenCalledWith(expect.objectContaining({ path: "example.ts", ref: "abc123" }));
  });

  it("supports content search mode, groups matches, shows default-branch note, and jumps to the matched line", async () => {
    adapter.file.mockResolvedValue({
      ...file,
      path: "src/app.ts",
      content: "line 1\nline 2\nexport const magic = 1;\nline 4",
      line_count: 4,
    });
    adapter.search.mockResolvedValue({
      query: "magic",
      mode: "content",
      ref_note: "default_branch_only",
      truncated: false,
      matches: [
        {
          path: "src/app.ts",
          name: "app.ts",
          kind: "file",
          line: 3,
          preview: "export const magic = 1;",
          match_start: 13,
          match_end: 18,
        },
      ],
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Content" }));
    const searchBox = screen.getByRole("searchbox", { name: "Search code content..." });
    fireEvent.change(searchBox, { target: { value: "m" } });
    expect(screen.getByText("Enter at least 2 characters to search code content.")).toBeVisible();
    fireEvent.change(searchBox, { target: { value: "magic" } });
    fireEvent.keyDown(searchBox, { key: "Enter" });
    expect(await screen.findByText("GitHub content search covers the default branch only.")).toBeVisible();
    expect(adapter.search).toHaveBeenCalledWith(expect.objectContaining({ query: "magic", mode: "content" }));
    const hitButton = await screen.findByRole("button", { name: /L3/ });
    fireEvent.click(hitButton);
    const highlight = await screen.findByTestId("source-line-highlight");
    expect(highlight).toHaveStyle({ top: "42px", height: "21px" });
  });

  it("jumps to and highlights the requested initial line range", async () => {
    adapter.file.mockResolvedValue({
      ...file,
      path: "example.ts",
      content: "l1\nl2\nl3\nl4\nl5",
      line_count: 5,
    });
    mount({ initialSelection: { path: "example.ts", line: 2, endLine: 4 } });
    const highlight = await screen.findByTestId("source-line-highlight");
    expect(highlight).toHaveStyle({ top: "21px", height: "63px" });
  });

  it("mounts the source_code selection wrapper only around code text and not the line gutter", async () => {
    const view = mount({ initialSelection: { path: "example.ts" } });
    await screen.findByRole("button", { name: "Copy code" });
    const wrapper = view.container.querySelector('[data-selection-source="source_code"]');
    expect(wrapper).toBeInTheDocument();
    expect(wrapper?.querySelector("code")).toBeInTheDocument();
    expect(wrapper?.textContent).not.toMatch(/^1\n2$/);
  });

  it("opens Quick Open with Cmd/Ctrl+P, shows recent files, searches filenames, and opens via keyboard", async () => {
    adapter.file.mockImplementation(async ({ path }) => ({
      ...file,
      path,
      content: `// ${path}\nexport const ok = true;\n`,
    }));
    adapter.search.mockResolvedValue({
      query: "router",
      truncated: false,
      matches: [
        { path: "server/cmd/server/router.go", name: "router.go", kind: "file" },
        { path: "apps/web/router.ts", name: "router.ts", kind: "file" },
      ],
    });
    mount({ initialSelection: { path: "example.ts" } });
    await screen.findByRole("button", { name: "Copy code" });

    // Cmd+P opens Quick Open and lists recently opened file when empty.
    fireEvent.keyDown(window, { key: "p", metaKey: true });
    const dialog = await screen.findByTestId("source-quick-open-dialog");
    expect(dialog).toHaveTextContent("Recent files");
    expect(dialog).toHaveTextContent("example.ts");

    // Typing queries filename search; ArrowDown + Enter opens second match.
    const quickInput = screen.getByPlaceholderText("Type a filename to open...");
    fireEvent.change(quickInput, { target: { value: "router" } });

    await waitFor(() => {
      expect(adapter.search).toHaveBeenCalledWith(
        expect.objectContaining({ query: "router", mode: "filename" }),
      );
    });
    expect(await screen.findByRole("option", { name: /router\.ts/ })).toBeInTheDocument();

    fireEvent.keyDown(quickInput, { key: "ArrowDown" });
    fireEvent.keyDown(quickInput, { key: "Enter" });

    await waitFor(() => {
      expect(useSourceCodeStore.getState().scopes.page?.activeFilePath).toBe("apps/web/router.ts");
    });
  });

  it("navigates sidebar content search results with ArrowDown/ArrowUp + Enter and jumps to the matched line", async () => {
    adapter.file.mockResolvedValue({
      ...file,
      path: "src/app.ts",
      content: "l1\nl2\nl3\nexport const secondHit = 2;\nl5",
      line_count: 5,
    });
    adapter.search.mockResolvedValue({
      query: "Hit",
      truncated: false,
      matches: [
        { path: "src/app.ts", name: "app.ts", kind: "file", line: 2, preview: "const firstHit = 1;" },
        { path: "src/app.ts", name: "app.ts", kind: "file", line: 4, preview: "export const secondHit = 2;" },
      ],
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Content" }));
    const searchBox = screen.getByRole("searchbox", { name: "Search code content..." });
    fireEvent.change(searchBox, { target: { value: "Hit" } });
    fireEvent.keyDown(searchBox, { key: "Enter" });

    await screen.findByRole("button", { name: /L4/ });
    // ArrowDown twice selects the second match (L4), Enter opens & jumps.
    fireEvent.keyDown(searchBox, { key: "ArrowDown" });
    fireEvent.keyDown(searchBox, { key: "ArrowDown" });
    fireEvent.keyDown(searchBox, { key: "Enter" });

    const highlight = await screen.findByTestId("source-line-highlight");
    expect(highlight).toHaveStyle({ top: "63px", height: "21px" });
  });

  it("copies path:line reference and direct link from the viewer header when lines are highlighted", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    adapter.file.mockResolvedValue({
      ...file,
      path: "src/auth.ts",
      content: "l1\nl2\nl3\nl4\nl5",
      line_count: 5,
    });
    mount({ initialSelection: { path: "src/auth.ts", line: 2, endLine: 4 } });
    await screen.findByTestId("source-line-highlight");

    fireEvent.click(screen.getByRole("button", { name: "Copy path:line" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("src/auth.ts:L2-L4");
    });

    fireEvent.click(screen.getByRole("button", { name: "Copy direct link" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringContaining("/acme/projects/project/code?resource=resource&path=src%2Fauth.ts&line=2&endLine=4"),
      );
    });
  });
});
