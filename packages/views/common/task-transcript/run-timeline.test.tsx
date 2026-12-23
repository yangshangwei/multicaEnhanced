// @vitest-environment jsdom

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import type { LaneSegment, TraceLanes } from "./build-steps";
import { aggregateLaneSegments, RunTimeline } from "./run-timeline";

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
});
