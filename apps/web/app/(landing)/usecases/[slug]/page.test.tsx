// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupportedLocale } from "@multica/core/i18n";

const localeState = vi.hoisted(() => ({ current: "en" as SupportedLocale }));

vi.mock("@/lib/use-cases-i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/use-cases-i18n")>();
  return {
    ...actual,
    getUseCaseLocale: vi.fn(async () => localeState.current),
  };
});

vi.mock("@/features/landing/components/landing-header", () => ({
  LandingHeader: () => <header data-testid="landing-header" />,
}));

vi.mock("@/features/landing/components/landing-footer", () => ({
  LandingFooter: () => <footer data-testid="landing-footer" />,
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    width,
    height,
  }: {
    src: string;
    alt: string;
    width?: number;
    height?: number;
  }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} width={width} height={height} />
  ),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

import UseCasePage, { generateMetadata } from "./page";

afterEach(cleanup);

describe("UseCasePage static Markdown/MDX rendering", () => {
  it("renders English auto-data-analysis with matching TOC heading IDs, 3 screenshots, and CTAs", async () => {
    localeState.current = "en";
    const meta = await generateMetadata({
      params: Promise.resolve({ slug: "auto-data-analysis" }),
    });
    expect(meta.title).toContain("senior data analyst");

    const element = await UseCasePage({
      params: Promise.resolve({ slug: "auto-data-analysis" }),
    });
    const { container } = render(element);

    const figures = container.querySelectorAll("article figure");
    expect(figures).toHaveLength(3);
    expect(figures[0]?.querySelector("img")?.getAttribute("src")).toBe(
      "/usecases/auto-data-analysis/hero.webp",
    );

    const tocLinks = Array.from(container.querySelectorAll("aside nav a"));
    expect(tocLinks.length).toBeGreaterThanOrEqual(5);
    for (const link of tocLinks) {
      const id = link.getAttribute("href")?.replace(/^#/, "");
      expect(id).toBeTruthy();
      expect(container.querySelector(`article [id="${id}"]`)).not.toBeNull();
    }

    const ctaLinks = Array.from(container.querySelectorAll("article a"));
    expect(ctaLinks.some((a) => a.textContent?.includes("Start free"))).toBe(
      true,
    );
    expect(
      ctaLinks.some(
        (a) =>
          a.textContent?.includes("Read the setup guide") &&
          a.getAttribute("href") === "/docs",
      ),
    ).toBe(true);
  });

  it("renders Chinese auto-data-analysis with localized headings, screenshots, and /docs/zh CTA", async () => {
    localeState.current = "zh-Hans";
    const element = await UseCasePage({
      params: Promise.resolve({ slug: "auto-data-analysis" }),
    });
    const { container } = render(element);

    expect(container.querySelector("h1")?.textContent).toContain("高级数据分析师");
    expect(container.querySelectorAll("article figure")).toHaveLength(3);

    const tocLinks = Array.from(container.querySelectorAll("aside nav a"));
    expect(tocLinks.length).toBeGreaterThanOrEqual(5);
    for (const link of tocLinks) {
      const id = link.getAttribute("href")?.replace(/^#/, "");
      expect(id).toBeTruthy();
      expect(container.querySelector(`article [id="${id}"]`)).not.toBeNull();
    }

    const ctaLinks = Array.from(container.querySelectorAll("article a"));
    expect(
      ctaLinks.some(
        (a) =>
          a.textContent?.includes("阅读上手指南") &&
          a.getAttribute("href") === "/docs/zh",
      ),
    ).toBe(true);
  });
});
