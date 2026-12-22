// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { Agent, KnowledgeDocument, SearchIssueResult, SearchProjectResult } from "@multica/core/types";
import {
  extractCachedIssues,
  extractCachedKnowledgeDocuments,
  extractCachedProjects,
  filterAgents,
  filterCachedIssues,
  filterCachedKnowledgeDocuments,
  filterCachedProjects,
  mergeById,
} from "./local-cache-search";

const noPinyin = () => false;

describe("local-cache-search", () => {
  it("extracts and deduplicates issues across list/detail/pages/groups shapes while enforcing workspace isolation", () => {
    const qc = new QueryClient();
    qc.setQueryData(["issues", "ws-1", "list"], {
      issues: [
        { id: "i1", workspace_id: "ws-1", identifier: "MUL-1", title: "Alpha", status: "todo" },
        { id: "i-foreign", workspace_id: "ws-2", identifier: "OTH-9", title: "Foreign", status: "todo" },
      ],
    });
    qc.setQueryData(["issues", "ws-1", "infinite"], {
      pages: [
        {
          issues: [
            { id: "i1", workspace_id: "ws-1", identifier: "MUL-1", title: "Alpha", status: "todo" },
            { id: "i2", workspace_id: "ws-1", identifier: "MUL-2", title: "Beta", status: "in_progress" },
          ],
        },
      ],
    });
    qc.setQueryData(["issues", "ws-1", "grouped"], {
      groups: [
        {
          issues: [
            { id: "i3", workspace_id: "ws-1", identifier: "MUL-3", title: "Gamma", status: "done" },
          ],
        },
      ],
    });
    qc.setQueryData(["issues", "ws-1", "detail", "i4"], {
      id: "i4",
      workspace_id: "ws-1",
      identifier: "MUL-4",
      title: "Delta",
      status: "todo",
    });

    const extracted = extractCachedIssues(qc, "ws-1");
    expect(extracted.map((i) => i.id).sort()).toEqual(["i1", "i2", "i3", "i4"]);
  });

  it("ranks exact identifier, identifier prefix, title prefix, substring, and pinyin hits", () => {
    const issues = [
      { id: "sub", identifier: "MUL-90", title: "Fix mul-1 bug", status: "todo", match_source: "title" },
      { id: "title-prefix", identifier: "MUL-91", title: "mul-1 follow-up", status: "todo", match_source: "title" },
      { id: "id-prefix", identifier: "MUL-12", title: "Other", status: "todo", match_source: "title" },
      { id: "exact", identifier: "MUL-1", title: "Other", status: "todo", match_source: "title" },
      { id: "pinyin", identifier: "MUL-99", title: "中文任务", status: "todo", match_source: "title" },
    ] as unknown as SearchIssueResult[];

    expect(filterCachedIssues(issues, "mul-1", noPinyin).map((i) => i.id)).toEqual([
      "exact",
      "id-prefix",
      "title-prefix",
      "sub",
    ]);
    expect(
      filterCachedIssues(issues, "zw", (name, q) => name === "中文任务" && q === "zw").map((i) => i.id),
    ).toEqual(["pinyin"]);
  });

  it("extracts cached projects without confusing them with issues", () => {
    const qc = new QueryClient();
    qc.setQueryData(["projects", "ws-1", "list"], [
      { id: "p1", workspace_id: "ws-1", title: "Core Platform", status: "in_progress" },
      { id: "i-sneaky", workspace_id: "ws-1", identifier: "MUL-1", title: "Not a project", status: "todo" },
      { id: "p-foreign", workspace_id: "ws-2", title: "Other WS", status: "planned" },
    ]);

    const projects = extractCachedProjects(qc, "ws-1");
    expect(projects.map((p) => p.id)).toEqual(["p1"]);
    expect(filterCachedProjects(projects as SearchProjectResult[], "core", noPinyin).map((p) => p.id)).toEqual([
      "p1",
    ]);
  });

  it("filters active workspace agents and skips archived agents", () => {
    const agents = [
      { id: "a1", name: "Code Reviewer", description: "PR helper", archived_at: null },
      { id: "a2", name: "Archived Bot", description: "Retired", archived_at: "2026-01-01T00:00:00Z" },
    ] as unknown as Agent[];

    expect(filterAgents(agents, "agents", noPinyin).map((a) => a.id)).toEqual(["a1"]);
    expect(filterAgents(agents, "archived", noPinyin)).toEqual([]);
  });

  it("extracts and ranks account-safe cached knowledge documents by title, pinyin, tags, and summary", () => {
    const qc = new QueryClient();
    qc.setQueryData(["personal-knowledge", "documents", { status: "all" }], [
      { id: "k1", title: "Deployment Runbook", summary: "Prod steps", tags: ["ops"], status: "active" },
      { id: "k2", title: "Notes", summary: "Contains runbook ref", tags: [], status: "draft" },
    ]);
    qc.setQueryData(["personal-knowledge", "document", "k3"], {
      id: "k3",
      title: "Ops Checklist",
      summary: "",
      tags: ["runbook"],
      status: "active",
    });

    const docs = extractCachedKnowledgeDocuments(qc);
    expect(docs.map((d) => d.id).sort()).toEqual(["k1", "k2", "k3"]);

    const ranked = filterCachedKnowledgeDocuments(docs as KnowledgeDocument[], "runbook", noPinyin);
    expect(ranked[0]?.id).toBe("k1");
    expect(ranked.map((d) => d.id).sort()).toEqual(["k1", "k2", "k3"]);
  });

  it("deduplicates merged server and local results while keeping primary ranking first", () => {
    const merged = mergeById(
      [{ id: "s1", label: "server-1" }, { id: "shared", label: "server-shared" }],
      [{ id: "shared", label: "local-shared" }, { id: "l1", label: "local-1" }],
    );
    expect(merged).toEqual([
      { id: "s1", label: "server-1" },
      { id: "shared", label: "server-shared" },
      { id: "l1", label: "local-1" },
    ]);
  });

  it("falls back gracefully in pinyin-lazy when the dynamic chunk fails to load", async () => {
    vi.resetModules();
    vi.doMock("../editor/extensions/pinyin-match", () => {
      throw new Error("chunk load error");
    });
    const mod = await import("./pinyin-lazy");
    expect(mod.isPinyinMatcherLoaded()).toBe(false);
    expect(mod.matchesPinyinLazy("设置", "sz")).toBe(false);

    const matcher = await mod.preloadPinyinMatcher();
    expect(matcher("设置", "sz")).toBe(false);
    expect(mod.isPinyinMatcherLoaded()).toBe(false);
    vi.doUnmock("../editor/extensions/pinyin-match");
  });
});
