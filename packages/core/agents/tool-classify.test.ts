// @vitest-environment node
import { describe, expect, it } from "vitest";
import { classifyTool, isShellToolInput, shortenToolPath } from "./tool-classify";

describe("classifyTool", () => {
  it("detects plan/todo tools when list payload is present", () => {
    expect(classifyTool("TodoWrite", { todos: [{ content: "step 1" }] })).toBe("plan");
    expect(classifyTool("update_plan", { plan: [{ step: "a" }] })).toBe("plan");
    expect(classifyTool("TodoWrite", {})).toBe("other");
  });

  it("detects shell commands by input or tool name", () => {
    expect(classifyTool("Bash", { command: "pnpm test" })).toBe("command");
    expect(classifyTool("custom_tool", { command: "echo hi" })).toBe("command");
    expect(classifyTool("run_command")).toBe("command");
    expect(isShellToolInput({ command: "ls" })).toBe(true);
    expect(isShellToolInput({ file_path: "a.ts" })).toBe(false);
  });

  it("detects write/edit tools", () => {
    expect(classifyTool("Edit", { file_path: "a.ts", old_string: "x", new_string: "y" })).toBe("write");
    expect(classifyTool("Write", { file_path: "a.ts", content: "hello" })).toBe("write");
    expect(classifyTool("apply_patch", { changes: [] })).toBe("write");
  });

  it("detects read/search tools", () => {
    expect(classifyTool("Read", { file_path: "a.ts" })).toBe("read");
    expect(classifyTool("Grep", { pattern: "foo" })).toBe("read");
    expect(classifyTool("web_search", { query: "vitest" })).toBe("read");
  });

  it("shortens long paths to last two segments", () => {
    expect(shortenToolPath("/Users/dev/repo/server/internal/auth/session.go")).toBe("auth/session.go");
    expect(shortenToolPath("src\\auth\\token.ts")).toBe("auth/token.ts");
    expect(shortenToolPath("README.md")).toBe("README.md");
    expect(shortenToolPath("   ")).toBeNull();
  });
});
