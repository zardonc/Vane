# Spec #17 — issues #22 and #23

Source baseline: `b6d860f17ebff9c969518d387992f40fcfb91c561bad48b481711b3dd49a959f`.
Local validation date: December 28, 2026. Platform: Windows; native `vane-mcp`.

The user approved real daemon HTTP/WS/MCP clients and the shared workbench UI
as the test boundaries. `src/acceptance.test.ts` starts the production daemon
in separate Node processes, with the real native lock and SQLite. Ledger setup
uses the existing public RuntimeStore interface; assertions use the daemon,
standard MCP SDK clients, and the actual shared React workbench in Edge.

## Implemented and exercised

| Requirement | External evidence |
| --- | --- |
| T01/T11, current stage | Two simultaneous cold starters produce one writer and an authenticated attachment; the incumbent remains reachable. Nonempty projects, Task and Run bindings survive startup; HTTP reports WAL/FULL. |
| Authentication | Missing/invalid tokens, forged Host/Origin, cross-project and forged Workspace requests, wrong role, and session management/approval calls are denied. Standard MCP tools deny cross-project calls. |
| MCP and thin bridge | Standard SDK initialization, tools/list and tools/call work over Streamable HTTP and the TS stdio bridge. Tier 0 matches the actual advertised input schemas. Host capability states choose supported HTTP or stdio, with unknown support kept unavailable. |
| T05, current stage | UI WebSockets reconnect; UI, tray and active Run leases prevent idle exit. Idle shutdown removes the connection record; explicit shutdown blocks automatic wake, and explicit restart clears the marker after locking. |
| Shared workbench | The production bundle opens a project, displays all four panels, searches knowledge, previews/mutes context, and focuses/restores the panels. Browser errors are absent; URL and localStorage contain no credential. |
| C1 / declarations | Opening and previewing never execute package scripts. Declared scripts/configuration sources and reverse anchors are visible; changed declarations rebuild as declared, never observed/verified. |
| S01 / stable input | Tier 0 uses current server tool schemas. Stable knowledge sorts by layer/pack/concept and normalizes LF; goal/handoff changes and equivalent CRLF knowledge retain Tier 0–1 bytes. |
| S02 / current knowledge | Preview rereads knowledge/source/facts and checks again before returning. Scoped previews use the bound Task's physical directory and separate derived cache; a changed Task source cannot borrow a fresh primary-project result. Pin does not admit stale content. L3 changes remain excluded until a management snapshot confirmation; confirmation survives daemon restart. |
| S03 / controlled context | Pin/Mute and independent Tier 1/2 budgets expose selection/exclusion reasons. Exact pinned lookup works beyond bounded enumeration. Tier 3 contains actual cwd/baseline, goal, constraints and three-column handoff. |
| Honest metrics | Bytes and Vane digests are measured. Driver/provider/cache visibility stays unknown/null. Later R06 Run grading has an evidence contract without fabricated execution evidence. |

## Reproduction

Build the native binary using the repository's documented Windows MSVC setup,
then run `pnpm build` and `pnpm test`. The latter builds the shared UI bundle
before the test suite. `VANE_UI_BROWSER` can choose a locally installed browser
channel; Windows defaults to installed Edge. Without an available browser,
the UI case explicitly skips and cannot be counted as UI acceptance.

Targeted fixtures: `pnpm exec vitest run apps/daemon/src/acceptance.test.ts`.
Run the shared bundle build first when using this direct command.

Logs are retained under ignored `target/p22-*` and `target/p23-*`. The first
full run had 210 passed, one skipped and two failures: the old exact ledger
diagnostic assertion omitted the new fullfsync field, and T07 measured
1,147.051 ms against the unchanged 1,000 ms threshold. The assertion was
updated; its targeted suite passed. The timing failure is not explained by
that targeted check, which began after the full run ended.

The second full run passed 211 tests with one skipped and T07 alone failing
at 1,132.276 ms. An isolated T07 run passed at 959.499 ms. The serialized
full run passed 212 tests with one skipped and T07 alone failing at
1,173.476 ms. This remains an unresolved timing gate; the timed `refresh()`
path and 5,000-document/1,000 ms assertion were not changed for these tickets.
Later Task-directory and safe-CLI regressions were added separately.
The final correctness project passed **196 tests with one explicit live skip**
across 24 passing files and one skipped file; all eleven daemon/UI cases passed.
The final TypeScript build and lint passed. No full-suite green claim is made:
the T07 full-run timing gate and real macOS acceptance remain open.

## Remaining stage gates

Real macOS multiprocess/native acceptance is unavailable here. Implementing
macOS fullfsync and the native lock backend is not dual-platform acceptance.
Issues #19/#21 and this stage remain open for that evidence. These changes
do not open code-writing runners, implement R06 dispatch/grading, or establish
T02/H4b value measurements. Full Electron distribution remains later work.
