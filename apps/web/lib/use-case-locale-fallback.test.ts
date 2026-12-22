// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeUseCasePagesWithEnglishFallback } from "./use-case-locale-fallback";
import {
  extractUseCaseToc,
  getUseCasePageForLocale,
  getUseCasePagesForLocale,
  loadUseCasesFromDir,
  parseUseCaseMdx,
  splitUseCaseBody,
  useCasesSource,
  type UseCasePage,
} from "./use-cases-source";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("mergeUseCasePagesWithEnglishFallback", () => {
  it("keeps localized pages ahead of English fallback pages", () => {
    const localizedPages = [
      { slugs: ["localized"], data: { title: "Localized" } },
    ];
    const englishPages = [
      { slugs: ["localized"], data: { title: "English duplicate" } },
      { slugs: ["english-only"], data: { title: "English only" } },
    ];

    expect(
      mergeUseCasePagesWithEnglishFallback(localizedPages, englishPages),
    ).toEqual([
      { slugs: ["localized"], data: { title: "Localized" } },
      { slugs: ["english-only"], data: { title: "English only" } },
    ]);
  });

  it("dedupes nested slugs by full path", () => {
    const localizedPages = [{ slugs: ["teams", "ops"] }];
    const englishPages = [
      { slugs: ["teams", "ops"] },
      { slugs: ["teams", "support"] },
    ];

    expect(
      mergeUseCasePagesWithEnglishFallback(localizedPages, englishPages).map(
        (page) => page.slugs.join("/"),
      ),
    ).toEqual(["teams/ops", "teams/support"]);
  });
});

describe("use case source locale fallback", () => {
  it("keeps localized and English-only pages in the production index wrapper", () => {
    const localizedPage = {
      slugs: ["localized"],
      url: "/usecases/localized",
      locale: "zh",
      data: {
        title: "Localized",
        hero_image: "/hero.webp",
        updated_at: "2026-05-22",
        body: "",
        toc: [],
      },
    } satisfies UseCasePage;
    const englishDuplicate = {
      slugs: ["localized"],
      url: "/usecases/localized",
      locale: "en",
      data: {
        title: "English duplicate",
        hero_image: "/hero.webp",
        updated_at: "2026-05-22",
        body: "",
        toc: [],
      },
    } satisfies UseCasePage;
    const englishOnly = {
      slugs: ["english-only"],
      url: "/usecases/english-only",
      locale: "en",
      data: {
        title: "English only",
        hero_image: "/hero.webp",
        updated_at: "2026-05-22",
        body: "",
        toc: [],
      },
    } satisfies UseCasePage;

    vi.spyOn(useCasesSource, "getPages").mockImplementation((lang) => {
      if (lang === "zh") return [localizedPage];
      if (lang === "en") return [englishDuplicate, englishOnly];
      return [];
    });

    expect(
      getUseCasePagesForLocale("zh-Hans").map((page) => page.slugs.join("/")),
    ).toEqual(["localized", "english-only"]);
  });

  it("falls back to English-only detail pages in the production detail wrapper", () => {
    const localizedPage = {
      slugs: ["localized"],
      url: "/usecases/localized",
      locale: "zh",
      data: {
        title: "Localized",
        hero_image: "/hero.webp",
        updated_at: "2026-05-22",
        body: "",
        toc: [],
      },
    } satisfies UseCasePage;
    const englishOnly = {
      slugs: ["english-only"],
      url: "/usecases/english-only",
      locale: "en",
      data: {
        title: "English only",
        hero_image: "/hero.webp",
        updated_at: "2026-05-22",
        body: "",
        toc: [],
      },
    } satisfies UseCasePage;

    vi.spyOn(useCasesSource, "getPage").mockImplementation((slugs, lang) => {
      const key = `${lang}:${slugs.join("/")}`;
      if (key === "zh:localized") return localizedPage;
      if (key === "en:english-only") return englishOnly;
      return undefined;
    });

    expect(getUseCasePageForLocale(["localized"], "zh-Hans")).toBe(
      localizedPage,
    );
    expect(getUseCasePageForLocale(["english-only"], "zh-Hans")).toBe(
      englishOnly,
    );
  });
});

describe("static use-case MDX loader", () => {
  it("loads the checked-in English and Chinese auto-data-analysis pages with TOC and screenshots", () => {
    const enPage = getUseCasePageForLocale(["auto-data-analysis"], "en");
    const zhPage = getUseCasePageForLocale(["auto-data-analysis"], "zh-Hans");

    expect(enPage).toBeDefined();
    expect(zhPage).toBeDefined();
    expect(enPage!.data.title).toContain("senior data analyst");
    expect(enPage!.data.updated_at).toBe("2026-05-22");
    expect(enPage!.data.hero_image).toBe("/usecases/auto-data-analysis/hero.webp");
    expect(enPage!.data.toc.map((item) => item.url)).toEqual([
      "#what-multica-is",
      "#how-we-wired-it-up",
      "#putting-work-in-front-of-him-and-the-work-he-picks-up-himself",
      "#what-changed-for-the-team",
      "#hire-one-in-your-own-workspace",
      "#further-reading",
    ]);

    const enScreenshots = splitUseCaseBody(enPage!.data.body).filter(
      (s) => s.type === "screenshot",
    );
    expect(enScreenshots).toHaveLength(3);
    expect(enScreenshots[0]!.props).toMatchObject({
      src: "/usecases/auto-data-analysis/hero.webp",
      width: 1600,
      height: 1181,
      priority: true,
    });

    expect(zhPage!.data.title).toContain("高级数据分析师");
    expect(zhPage!.data.toc.length).toBeGreaterThanOrEqual(5);
    const zhScreenshots = splitUseCaseBody(zhPage!.data.body).filter(
      (s) => s.type === "screenshot",
    );
    expect(zhScreenshots).toHaveLength(3);
  });

  it("extracts headings while ignoring fenced code blocks and strips inline syntax", () => {
    const md = [
      "## **Overview** & `Setup`",
      "```md",
      "## Not a heading",
      "```",
      "### Details [here](/docs)",
      "## **Overview** & `Setup`",
    ].join("\n");

    expect(extractUseCaseToc(md)).toEqual([
      { title: "Overview & Setup", url: "#overview--setup", depth: 2 },
      { title: "Details here", url: "#details-here", depth: 3 },
      { title: "Overview & Setup", url: "#overview--setup-1", depth: 2 },
    ]);
  });

  it("keeps <Screenshot /> inside fenced code blocks as raw markdown", () => {
    const md = [
      "Intro",
      "",
      "```mdx",
      '<Screenshot src="/x.png" alt="a" width={100} height={100} />',
      "```",
      "",
      '<Screenshot src="/real.png" alt="Real" width={800} height={600} />',
    ].join("\n");

    const segments = splitUseCaseBody(md);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ type: "markdown" });
    expect(segments[1]).toEqual({
      type: "screenshot",
      props: { src: "/real.png", alt: "Real", width: 800, height: 600 },
    });
  });

  it("rejects missing required frontmatter fields and scans nested directories", () => {
    expect(() =>
      parseUseCaseMdx("---\ntitle: Missing fields\n---\nBody", "bad.en.mdx"),
    ).toThrow();

    const dir = mkdtempSync(join(tmpdir(), "usecases-test-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "teams"), { recursive: true });
    writeFileSync(
      join(dir, "teams", "ops.en.mdx"),
      [
        "---",
        "title: Ops Team",
        "hero_image: /ops.webp",
        "updated_at: 2026-06-01",
        "---",
        "## First section",
      ].join("\n"),
    );

    const loaded = loadUseCasesFromDir(dir);
    expect(loaded.en).toHaveLength(1);
    expect(loaded.en[0]!.slugs).toEqual(["teams", "ops"]);
    expect(loaded.en[0]!.data.updated_at).toBe("2026-06-01");
    expect(loaded.zh).toHaveLength(0);
  });

  it("handles multi-line YAML frontmatter, Date normalization, missing dirs, and path traversal slugs safely", () => {
    const parsed = parseUseCaseMdx(
      [
        "\uFEFF---",
        'title: "Quoted: title with colon"',
        "description: |",
        "  Line one",
        "  Line two",
        "hero_image: /hero.webp",
        "updated_at: 2026-05-22",
        "---",
        "Body text",
      ].join("\n"),
      "multiline.en.mdx",
    );
    expect(parsed.title).toBe("Quoted: title with colon");
    expect(parsed.description).toContain("Line one\nLine two");
    expect(parsed.updated_at).toBe("2026-05-22");

    // Non-existent content directory returns empty arrays instead of throwing.
    expect(loadUseCasesFromDir(join(tmpdir(), "does-not-exist-usecases"))).toEqual({
      en: [],
      zh: [],
    });

    // Traversal slugs never hit the filesystem and resolve to undefined.
    expect(getUseCasePageForLocale(["..", "..", "etc", "passwd"], "en")).toBeUndefined();
    expect(getUseCasePageForLocale(["../package.json"], "zh-Hans")).toBeUndefined();
  });

  it("parses multi-line <Screenshot /> blocks with escaped quotes and rejects unsafe src protocols", () => {
    const md = [
      "<Screenshot",
      '  src="/usecases/demo/shot.webp"',
      '  alt="Agent says \\"hello\\" to team"',
      "  caption={'User\\'s view with } brace'}",
      "  width={1200}",
      "  height={800}",
      "  priority",
      "/>",
    ].join("\n");

    const segments = splitUseCaseBody(md);
    expect(segments).toEqual([
      {
        type: "screenshot",
        props: {
          src: "/usecases/demo/shot.webp",
          alt: 'Agent says "hello" to team',
          caption: "User's view with } brace",
          width: 1200,
          height: 800,
          priority: true,
        },
      },
    ]);

    expect(() =>
      splitUseCaseBody(
        '<Screenshot src="javascript:alert(1)" alt="bad" width={100} height={100} />',
      ),
    ).toThrow();
  });
});
