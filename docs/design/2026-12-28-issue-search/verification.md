# Issue search implementation and verification

## Choices

- Reuse the existing controlled search input and canonical server query in Issues and My Issues across board/list/table/swimlane modes.
- Search literal, case-insensitive title words or a substring of the full visible identifier. Resolve the effective workspace prefix once within the read snapshot and reuse it for rows, groups, facets, and searched response formatting.
- Preserve current relation, filters, sorting, and the My Issues default Assigned scope. Reset transient input on workspace changes and retain it across view/scope changes.
- Render exact totals at their existing Query owners; preserve searched empty/error recovery and avoid loaded-row counts or local mirrors.
- Retain the current shell, controls and match-highlight styling. Allow the My Issues toolbar to wrap so scope controls remain usable.
- Center the clear button with inset/auto margins so the shared Button's normal press translation cannot move its hit target. Keep focus restoration, IME protection and touch sizing.
- Use existing dependencies and indexes. The controlled local 1,001-task sample did not justify a speculative new index.

## Executed checks

| Check | Result |
| --- | --- |
| Final focused frontend regression suites | 268 passed across 9 files |
| Final pointer/layout-related regressions | 36 passed |
| Backend quick-search/filter/cursor regressions | 24 named passed, 0 failed, 0 skipped |
| Guarded Go race replay | 24 named passed, 0 failed, 0 skipped; no ambient agent CLI invocation |
| Production browser acceptance | 5 passed, 0 failed, 0 skipped, 0 flaky, approximately 25.4 seconds |
| Views/Web/Desktop type checks | Passed |
| Go build and go vet | Passed |
| ESLint | 0 errors; 32 package warnings. The 3 warnings in changed production files were reproduced on HEAD. |
| Knip and UI export boundary | Passed |
| Final source/diff checks | No production source drift in the tested candidate; clean whitespace checks |

Browser cases cover both pages, all four view modes, English and Simplified
Chinese, scope/filter composition, full/partial identifiers, unloaded matches,
normal clear-button clicks, Escape, empty/error recovery and narrow windows.
Fixtures used a verified task-owned API database, separate from handler tests.

## Local request timing sample

The fixture had 1,001 tasks. Its unsearched root window contained 50 rows and a
continuation cursor; the target task was outside that first window.

| Request | Observed time | Verified membership |
| --- | --- | --- |
| Title search rows | 12.5 ms | Target found outside the initial window |
| Title search global facets | 7.4 ms | Exact global count 1 |
| Partial identifier rows | 32.6 ms | Exact total 273; first page contained 50 matching rows |

These are request timings from one controlled local run. The existing 250 ms UI
debounce is outside those timings. Grouped row branches intentionally do not
compute a global total; their branch total 0 is not used as the displayed search
count. The title-search count was verified from the existing status facet request
with `include_total: true`.

## Limits and retained evidence

The full Go repository suite and manual native Electron UI acceptance were not
run. Desktop integration was checked through its type checks and shared-view
regressions. Larger-workspace performance remains dependent on real data and
deployment conditions.

Earlier failed browser runs and the measured resting/pressed clear-button
geometry were retained privately. The final production screenshots are in
`implemented/`. Task requirements, design, decomposition, independent review and
raw verification summaries are recorded in the local Trellis issue-search task
(or its archive after completion).
