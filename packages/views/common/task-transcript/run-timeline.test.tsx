// @vitest-environment jsdom

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { timelineTicks, type LaneSegment, type TraceLanes } from "./build-steps";
import { aggregateLaneSegments, RunTimeline, selectVisibleTicks } from "./run-timeline";

afterEach(cleanup);

describe("aggregateLaneSegments", () => {
  it("caps arbitrary segment counts into <= 120 contiguous visual runs", () => {
    const segments: LaneSegment[] = [];
    for (let i = 0; i < 1000; i += 1) {
      segments.push({
        startMs: i * 100,
        durationMs: 80,
        kind: "tool",
      });
    }
    const aggregated = aggregateLaneSegments(segments, 100_000, 120);
    expect(aggregated.length).toBeLessThanOrEqual(120);
    expect(aggregated.length).toBeGreaterThan(0);
  });

  it("preserves error priority over think/tool/report within the same bucket", () => {
    const segments: LaneSegment[] = [
      { startMs: 0, durationMs: 1000, kind: "think" },
      { startMs: 100, durationMs: 300, kind: "tool" },
      { startMs: 200, durationMs: 20, kind: "error" },
    ];
    const aggregated = aggregateLaneSegments(segments, 10_000, 10);
    // Bucket 0 covers 0..1000ms and must keep error priority even though it is brief.
    expect(aggregated[0]?.kind).toBe("error");
  });
});

describe("RunTimeline", () => {
  it("renders a single SVG track per lane regardless of segment count and seeks on click", () => {
    const toolSegments: LaneSegment[] = Array.from({ length: 400 }, (_, i) => ({
      startMs: i * 250,
      durationMs: 200,
      kind: i === 200 ? "error" : "tool",
    }));
    const lanes: TraceLanes = {
      model: [{ startMs: 0, durationMs: 100_000, kind: "think" }],
      tool: toolSegments,
      totalMs: 100_000,
      modelMs: 100_000,
      toolMs: 80_000,
    };
    const onSeek = vi.fn();

    const { container } = renderWithI18n(
      <RunTimeline lanes={lanes} onSeek={onSeek} />,
    );

    const trackSvgs = container.querySelectorAll('svg[preserveAspectRatio="none"]');
    expect(trackSvgs.length).toBe(2);
    // Total SVG rects stay well below 400 raw segments thanks to 120-bucket aggregation.
    const rects = container.querySelectorAll('svg[preserveAspectRatio="none"] rect');
    expect(rects.length).toBeLessThanOrEqual(121);
    expect(rects.length).toBeGreaterThan(0);

    const toolTrack = trackSvgs[1]!.parentElement!;
    Object.defineProperty(toolTrack, "getBoundingClientRect", {
      value: () => ({ left: 0, width: 200, top: 0, height: 10, right: 200, bottom: 10 }),
    });
    fireEvent.click(toolTrack, { clientX: 100 });
    expect(onSeek).toHaveBeenCalledWith(50_000);
  });

  it("drops crowded trailing ticks in compact sidebar mode so 3m does not collide with 4m 14s", () => {
    const lanes: TraceLanes = {
      model: [{ startMs: 0, durationMs: 204_000, kind: "think" }],
      tool: [{ startMs: 140_000, durationMs: 50_000, kind: "tool" }],
      totalMs: 254_000,
      modelMs: 204_000,
      toolMs: 50_000,
    };

    const { container } = renderWithI18n(
      <RunTimeline compact lanes={lanes} onSeek={vi.fn()} />,
    );

    const tickTexts = Array.from(
      container.querySelectorAll("div.relative.h-3 > span"),
    ).map((el) => el.textContent);
    expect(tickTexts).toEqual(["0s", "2m", "4m 14s"]);
    expect(tickTexts).not.toContain("3m");
  });
});

describe("selectVisibleTicks", () => {
  it("drops intermediate ticks too close to the right-aligned end label in compact mode", () => {
    // 4m 6s (246s): raw 60s ticks include 3m at 73.2% (26.8% from end < 30% compact threshold).
    const raw4m6s = timelineTicks(246_000, 6);
    expect(raw4m6s).toEqual([0, 60_000, 120_000, 180_000, 246_000]);
    expect(selectVisibleTicks(raw4m6s, 246_000, true)).toEqual([
      0, 60_000, 120_000, 246_000,
    ]);

    // 4m 14s (254s) with compact maxTicks=3 keeps 0s, 2m, 4m 14s cleanly separated.
    const raw4m14sCompact = timelineTicks(254_000, 3);
    expect(selectVisibleTicks(raw4m14sCompact, 254_000, true)).toEqual([
      0, 120_000, 254_000,
    ]);
  });

  it("keeps denser ticks in wide mode while still preventing near-edge collisions", () => {
    // 4m 6s in wide mode: 3m is 26.8% from end (>= 16% wide threshold) so it stays.
    const raw4m6s = [0, 60_000, 120_000, 180_000, 246_000];
    expect(selectVisibleTicks(raw4m6s, 246_000, false)).toEqual(raw4m6s);

    // Tick at 90% (10% from end < 16% wide threshold) is dropped even in wide mode.
    expect(selectVisibleTicks([0, 50_000, 90_000, 100_000], 100_000, false)).toEqual([
      0, 50_000, 100_000,
    ]);
  });

  it("returns ticks unchanged when there are <= 2 ticks or totalMs is non-positive", () => {
    expect(selectVisibleTicks([0, 10_000], 10_000, true)).toEqual([0, 10_000]);
    expect(selectVisibleTicks([0, 5_000, 10_000], 0, true)).toEqual([0, 5_000, 10_000]);
  });
});
