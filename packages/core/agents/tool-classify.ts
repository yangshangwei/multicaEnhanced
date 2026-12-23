export type ToolCategory = "plan" | "command" | "write" | "read" | "other";

const PLAN_NAME_RE = /todo|update_plan|write_todos|task_plan/;
const COMMAND_NAME_RE = /\b(bash|shell|exec|terminal|run_command)\b/;
const WRITE_NAME_RE = /\b(write|edit|patch|replace|create_file|apply_patch)\b/;
const READ_NAME_RE = /\b(read|grep|glob|search|find|list|view|fetch)\b/;

export function isShellToolInput(input?: Record<string, unknown>): boolean {
  return typeof input?.command === "string";
}

export function classifyTool(
  toolName: string | undefined,
  input?: Record<string, unknown>,
): ToolCategory {
  const name = (toolName ?? "").toLowerCase();

  if (
    PLAN_NAME_RE.test(name) &&
    input &&
    (Array.isArray(input.todos) ||
      Array.isArray(input.plan) ||
      Array.isArray(input.steps) ||
      Array.isArray(input.items))
  ) {
    return "plan";
  }

  if (typeof input?.command === "string" || COMMAND_NAME_RE.test(name)) {
    return "command";
  }

  if (
    typeof input?.old_string === "string" ||
    typeof input?.content === "string" ||
    input?.changes !== undefined ||
    WRITE_NAME_RE.test(name)
  ) {
    return "write";
  }

  if (
    typeof input?.file_path === "string" ||
    typeof input?.path === "string" ||
    typeof input?.pattern === "string" ||
    typeof input?.query === "string" ||
    READ_NAME_RE.test(name)
  ) {
    return "read";
  }

  return "other";
}

export function shortenToolPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length <= 2) return segments.join("/");
  return segments.slice(-2).join("/");
}
