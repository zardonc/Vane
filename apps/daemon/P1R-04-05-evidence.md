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
Before review, the correctness project passed **196 tests with one explicit live skip**
across 24 passing files and one skipped file; all eleven daemon/UI cases passed.
After review fixes, the correctness project passed **199 tests with one explicit
live skip**, including all fourteen daemon/UI cases. Typechecking, the forced
TypeScript build, lint and the shared Vite bundle passed. No full-suite green claim is made:
the T07 full-run timing gate and real macOS acceptance remain open.

## Remaining stage gates

Real macOS multiprocess/native acceptance is unavailable here. Implementing
macOS fullfsync and the native lock backend is not dual-platform acceptance.
Issues #19/#21 and this stage remain open for that evidence. These changes
do not open code-writing runners, implement R06 dispatch/grading, or establish
T02/H4b value measurements. Full Electron distribution remains later work.

## Review fixes

The independent review of `f73fc97` found two documented-standard breaches,
two duplication concerns, and two Spec defects. Follow-up regressions reproduced
incorrect permission vocabulary, unverified handoff labelling, L2 external-root
bypass and query-dependent stable input; a separate raw-ID prefix regression
also failed before its fix.

- Only read_only permission is admitted; Workspace mode is separate.
- Caller handoff assertions carry caller_reported/unverified provenance.
- One bounded Git resolver and one browser-safe wire contract are shared.
- Project anchors always use the actual Task/project cwd. External source
  bindings are explicit, limited to L3 and validated at each lookup.
- Stable core selection is independent of query additions. Query-only rules
  and non-core pins use Tier 2, and IDs sort as raw layer/pack/concept tuples.

The five focused review regressions and the shared L3 binding fixture passed.
Final correctness is retained in `target/p22-p23-review-correctness.log`;
typecheck, build, lint and bundle logs use the same `p22-p23-review-` prefix.
The performance/platform gates above are preserved.

## Independent re-check disposition

Fresh Standards and Spec reviewers independently reviewed the fix commit
`7403d3786ad9ce5ccfdbf7b34b883d4269b1226878fb8a15386cb7972ba4c214`
against implementation commit `f73fc9719c4eb25a1aa5310c63f185a3fd512f26e12692b1d5175e27ba9500fd`.
Both confirmed the source baseline, commit range and clean working tree;
their re-checks were read-only and did not rerun tests.

### Standards

Both documented breaches (permission vocabulary and handoff provenance) and
both judgement calls (duplicate Git resolution and preview contracts) are
resolved. No new concrete finding was established in the fix hunks.
Remaining documented breaches: **0**. Remaining judgement calls: **0**.

### Spec

Both original defects (external anchors overriding actual Task sources and
query-dependent Tier 1) are resolved. Shared L3 admission and L3-to-L2
invalidation, safe exact Pins and raw ID ordering were also rechecked.
No confirmed missing requirement, scope creep or incorrect fix was found
within the focused re-check. Remaining Spec findings: **0**.

Review blockers: **none**. T07 full-suite timing and real macOS multiprocess
acceptance remain open stage gates; they are not included in finding counts.
Implementation and fixes are committed locally. No PR was opened or pushed,
and issues #22/#23 remain open for the acceptance evidence above.
Complete initial reports and re-check dispositions are retained locally in
`target/spec-17-issues-22-23-review.md`.

## Full review follow-up

The fresh full review at `5fd4318` found two Standards breaches (trailing-slash
UI keepalive and recovered login PATH propagation), one duplication judgement
call (loopback parsing), and two Spec defects (queried facts beyond the
inventory and Windows command launchers). Original findings remained fixed.
The full reports are retained in `target/code-review-22-23-5fd4318.md`.

Follow-up fixes merge query-hit facts with the bounded inventory, sort and
deduplicate them, retain budgets and recheck both sets. One browser-safe
parser supplies canonical loopback origins to the UI, CLI and bridge.
macOS bootstrap applies login PATH recovery; Doctor passes the recovered
environment to version and handshake probes. Windows command wrappers use
the same explicit interpreter configuration for both probes, including
quoted paths carried through the environment and fixed probe arguments.

Three real daemon/client regressions reproduced missing queried facts,
trailing-slash keepalive failure and Windows launcher failure, then passed.
The Windows fixture uses spaces, ampersands and literal percent characters
with the existing recorded-protocol peer. A macOS-only public daemon fixture
is retained for login PATH recovery; it is explicitly skipped on Windows.
The installed Codex `0.177.4` also passed the real daemon version/handshake
probe; authentication remains independently unverified. That receipt and
the corrected 101st fact are in `target/review-fix-live-doctor-result.json`.

Typecheck, forced TypeScript build, lint and the shared UI bundle passed.
The first follow-up full run passed 220 tests with two explicit skips and
one failure: the existing early-notification Codex case hit `cleanup_timeout`.
T07 passed at **986.062 ms** against its unchanged 1,000 ms limit. The exact
failed Codex case then passed in isolation; this does not explain the full-run
cleanup timeout or establish a green full suite. Both receipts are retained
in `target/review-fix-final-full.log` and `target/review-fix-cleanup-target.log`.
The full recheck passed **220 tests with two explicit skips**, with T07 alone
failing at **1,103.266 ms**. Every correctness test passed, including all
seventeen enabled daemon/UI cases; the new macOS fixture was skipped here.
The Codex early-notification case also passed in this full recheck. Its first
full-run cleanup timeout remains unexplained. The timing gate remains open,
and no full-suite green claim is made. See `target/review-fix-full-recheck.log`.
Fresh review receipts follow below.

## Fresh full-range review of the follow-up fixes

Fix commit: `86209c421570c061e630b5a0f934b91c8966e887c872fad7a87268218455da02`.
Both fresh independent reviewers verified the full source range from
`b6d860f17ebff9c969518d387992f40fcfb91c561bad48b481711b3dd49a959f`,
including four commits and 42 files, with the working tree clean.

### Standards

All original four findings and latest three findings are resolved. The shared
browser-safe parser, canonical UI/CLI/bridge origins, bootstrap and subprocess
PATH handling, explicit Windows launcher configuration and supervisor flag
forwarding introduced no confirmed new finding.
Remaining documented breaches: **0**. Remaining judgement calls: **0**.

### Spec

All original two findings and latest two findings are resolved. The reviewers
confirmed bounded fact/query union, deduplication, stable sorting, budget and
final rechecks; the real installed-CLI version/handshake receipt supports the
Windows launcher correction. No new missing requirement, incorrect fix or
scope expansion was confirmed. Remaining Spec findings: **0**.

Neither reviewer reran tests or modified tracked files. Full reports are
retained in `target/code-review-22-23-86209c4.md`. Review blockers: **none**.
T07 timing and real macOS native acceptance remain open; authentication is
still independently unverified. A post-validation process check found zero
Node processes matching the recorded-peer and stdio-supervisor paths, without
establishing a cause for the earlier cleanup timeout.
