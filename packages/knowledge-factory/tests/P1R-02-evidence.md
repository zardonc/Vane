# P1R-02 / issue #19 — implementation and review

## Review-fix checkpoint

The accepted implementation was committed and pushed as `4dca4f8`. The independent
Standards and Spec reviews compare it and the review fixes against #18 (`ec7659d`).
The following repairs are additional to the historical checkpoint receipts below.

- Standards: external approval, environment, anchor and declaration reads now use
  a captured snapshot prepared before SQLite writer transactions. A regression
  opens a second real index from the evidence callback through refresh, search and
  batch begin/abort. Foreign-workspace content receipts no longer suppress a valid
  current L3 mount. Shared eligibility rules, a named recheck snapshot and explicit
  content-change state address the three maintenance observations.
- Spec: declared Markdown provenance must be covered by confirmed source/environment
  dependencies before unanchored L2/L3 admission. Unsupported or uncovered declarations
  remain unknown. Compatibility batch scopes/results and original backups now live
  in `<cacheDirectory>.preserved`, alongside retired review observations; disposable
  cache reconstruction retains recovery locks and cannot revive an old human review.
  A legacy-cache upgrade regression verifies original backups and scopes survive
  migration, repeated reopen and cache deletion without changing source Markdown.

A fresh second review identified prefetch of foreign-workspace dependencies,
interrupted backup-copy retries, and schema-8 configuration reuse after rebuild.
All three reproduced through public opening/retrieval paths (`05-red.log` and
`06-config-red.log`) and pass after the fixes (`07-rechecks-green.log`, 14 tests).
Dependency capture now filters both content and mount receipts by current context;
cache rebuild discards previous-schema captured configurations; interrupted copying
accepts matching originals, retains differing copies and resumes after explicit
reconciliation. Prior original Standards/Spec objections are resolved. A final
independent recheck found **zero confirmed remaining Standards defects** and
**zero confirmed remaining Spec defects** in the repairs and inspected affected
paths. Both final rechecks used source inspection; parent-owned tests supply the
dynamic validation. Broader original-fix coverage also relies on the prior reviews.

The final default repository suite passed **194 tests with one live-provider skip**
(`target/p1r19/review/12-full-final.log`, exit 0); T07 measured **903.994 ms** with the
unchanged **1,000 ms** threshold and full 5,000-file read/hash/alias-check fixture.
The legacy-upgrade and additional recheck regressions are included in that run.
Typecheck, lint, build and whitespace checks passed. All **35** pre-existing files
still match `target/p1r18/baseline.json` byte-for-byte.

C6 on this source tree used 5,000 actual Markdown files / 102,954,983 source bytes,
24 positive queries and two negative queries. Recall@20 was **1.0**, p95 was
**3,591.951 ms**, and neither negative query returned a hit (`11-c6-final.log`, exit 0).
Each query retains complete snapshot reads and hashes. Declared-fact lookup p95
was **2.303 ms**, with 12 snapshots, 24 declaration-file reads and zero Git probes;
discovery p95 was **360.383 ms**. These counters do not establish physical I/O savings.

Earlier review validation remains retained: `01-full.log` had an outdated staging
fixture failure (corrected to the preserved path); `02-full.log` had T07 1,011.858 ms
and an ACP cleanup timeout. The latest complete run passed both with their original
deadlines. A subsequent `09-full.log` passed all 193 correctness tests with one live
skip but T07 measured 1,161.520 ms. The same-corpus diagnostic afterward measured
807.709 ms total, 728.374 ms full source read and 79.335 ms remaining work
(`10-profile.json`). The final complete run passed after the benchmark and review
commands finished. No single cause for the timing/cleanup variability is established.
Windows is verified locally; macOS and hosted CI remain unverified. #19 stays open
pending its platform acceptance, and this receipt does not claim dual-platform completion.

## Published implementation checkpoint 3

Parent: spec #17. Local validation date: 2026-12-27. Published base: `ec7659d`.
Checkpoint 3 was committed and pushed as `4dca4f8` to PR #16 after the user's
acceptance review. Standards and Spec reviews use the published #18 base `ec7659d`.
The complete file-hash receipt is `target/p1r19/checkpoint-3.json`; the base commit
alone does not identify this tree. Earlier checkpoints and failed runs are retained.

## Checkpoint 3: local acceptance recovery

- C1: matching pitfall path/tool/error scope is required for default retrieval;
  inspection explains unmatched scope. Superseded cards leave the default pool.
  Eligible L2 overrides, pack isolation and declared-fact invalidation remain covered.
- S02: L2 and confirmed L3 recheck independent actual workspace sources, expiration,
  invalid dates, active/upstream updates and same-size/same-timestamp replacements.
  Reopen and explicit inspection preserve the safe state and exclusion reasons.
- C6: exact LF retains indentation and blank lines; trimmed-only matches are stale
  with `format_or_indent_changed`. Ambiguous head/tail candidates remain unknown.
  Malformed/duplicate external evidence stays unknown, and deleting/rebuilding the
  disposable index preserves the external approval file byte-for-byte.
- T07: every snapshot still inspects entries, rejects links/hard-linked Markdown,
  reads all files and hashes all source text. Metadata discovery and byte reads now
  use separate complete passes. Refresh reuses logical keys and one-shot SHA-256,
  and avoids old-report parsing/graph-walk allocations where they are unnecessary.
- Windows cleanup: close awaits actual supervisor close and disappearance of its
  captured provider/grandchild tree within the original five-second deadline.
  Only `ESRCH` establishes absence; inspection errors remain failures. Concurrent
  close callers share completion. Safe timeout diagnostics retain the stalled phase.

The repository test configuration now runs correctness files in parallel, then the
existing freshness file alone in a later group. No tests, source reads or threshold
were removed. The measurement describes a dedicated incremental refresh; it does
not establish a 1,000 ms guarantee under competing filesystem/process workloads.

The final default repository run (`target/p1r19/75-repository-final.log`, exit 0)
passed **185 tests with one live-provider skip**, with T07 **918.631 ms** against
**1,000 ms**. Its exact collected count and source hashes are in the checkpoint receipt.
The preceding complete run passed **185 tests with one live-provider skip**, with
T07 **831.289 ms** against **1,000 ms** (`64-repository-final.log`). All 35 pre-existing
changed files are byte-identical to `target/p1r18/baseline.json`. Typecheck, lint and
build pass; final whitespace and preservation checks are included in the receipt.

## Measured C6 and declaration lookup

The final benchmark (`target/p1r19/c6-final.json`, command exit 0) uses 5,000 actual
Markdown files totaling **102,954,983 bytes**. Neutral ASCII padding is synthetic,
as declared in the fixture. Initial index population took **14,403.539 ms**.
Twelve expected positive queries run twice, with a 10,000-row candidate budget,
FTS5 unicode61/TS segmentation and literal fallback. Recall@20 is **1.0** across
24 samples, with no false positives for `a-b` or `C+--`. Nearest-rank query p95 is
**2,796.594 ms**. Every query still re-reads/hashes the complete corpus. C6 requires
reporting Recall@K/p95 and defines no latency pass threshold; T07 stays at 1,000 ms.

Twelve declared-fact lookups measured p95 **1.424 ms** and used 12 declaration
snapshot reads, 24 declaration-file reads and zero Git probes. Twelve actual
discoveries measured p95 **277.047 ms**, with 12 lists, 12 Git probes and 24 file
reads. These are public boundary counters, not inferred physical I/O savings or
runtime verification. The earlier completed benchmark measured query p95
2,133.613 ms; it predates the final source optimizations and is not the final receipt.

Reproduce from the repository root:

```powershell
pnpm test
pnpm --filter @vane/knowledge-factory benchmark:c6
pnpm run typecheck
pnpm run lint
pnpm run build
git diff --check
```

No macOS run or live-provider acceptance is claimed. This repository currently has
no GitHub Actions workflow; local Windows evidence does not satisfy the design's
dual-platform requirement. #19 stays open pending the remaining platform acceptance;
its implementation is published, and external approvals stay caller-owned.

The retained failure logs include the checkpoint-2 T07/cleanup failures, the
1,171.105/1,092.290 ms competing-workload runs, the 1,026 ms focused runs, and a
Vitest configuration run that accidentally duplicated test files (corrected before
the final single-collection run). Passing results do not erase these limitations.

## Checkpoint 2 historical receipt

Parent: spec #17. Date: 2026-12-27. Base: `ec7659d` (#18 implementation and review fixes).
Changes at this checkpoint are uncommitted. The base alone does not identify them.
Status: partial implementation. Checkpoint 2 is reviewable, but acceptance is incomplete.

## Checkpoint 2 continuation

The continuation adds caller-owned confirmed content/dependency evidence, L3 mount
snapshot previews/confirmation checks, shared-rule overrides, declared `project_facts`
and public `lookup_facts`. All approval records remain outside the disposable index;
no approval-writing API, script execution or execution verification was introduced.

- Content confirmations bind the logical key, exact document SHA and actual workspace/
  source-version/environment context. Missing or ambiguous confirmations stay unknown;
  changed content/dependencies are excluded. Pitfalls require source and environment
  evidence. A producer's stable or human-reviewed status does not create verification.
- `previewMount` reports a canonical physical path/hash manifest, added/changed/removed
  paths, dependency notices and confirmation requirements. L3 admission requires a
  current confirmed snapshot and valid dependencies. A separate content receipt cannot
  bypass mount dependency checks. Same-named concepts remain pack-isolated.
- An eligible stable/fresh L2 override suppresses the addressed L3 default even when
  the replacement text differs from the search query. Inspection reports the overriding
  project/key; ineligible overrides do not suppress defaults from any shared pack.
- Every search rechecks the current knowledge snapshot, anchors and external evidence.
  Default retrieval fails safely on source errors. Explicit inspection retains cached
  matches with `source:unavailable`, unknown freshness and a cached-evidence notice.
  Active upstream write scopes also exclude their dependent knowledge until settled.
- `lookup_facts` exposes only declared scripts/package-manager/config paths, their
  sources/dependency digest, project identity, state and exclusion reasons. It checks
  current declaration bytes, including added or changed lock/config dependencies.
  Same-size/same-timestamp replacements invalidate old facts. Refresh/rebuild accepts
  the current declaration snapshot. Original discovery tests remain intact.

New public regressions use real source/declaration files and SQLite through the
approved index boundary. Focused retrieval/inspection/fact tests pass (18 tests in
`32-inspection-green.log`); all five mount/baseline tests pass in
`36-mount-dependencies-green.log`. Typecheck, lint, build and whitespace checks pass.
All 35 original pre-existing changed files remain byte-identical to the #18 baseline.

The serialized full repository suite finished with **176 passed, 1 skipped, 2 failed**
in `target/p1r19/41-repository.log`. The other failure is the Windows gateway's
`successful transport close removes every captured owned process` (`cleanup_failed`)
in the unchanged agent-gateway package. No successful full-suite result is claimed.
T07 failed at **1156.632 ms** against
the unchanged **1000 ms** threshold in that serialized-file run. The earlier package
run failed at 1150.540 ms and also found two inspection regressions, now corrected.
Those failures are retained, not presented as accepted runs.

Public-boundary profiling measured 1220.836 ms total, 1144.521 ms in source reading
and 76.315 ms in the remaining index/freshness path. Separate metadata and byte-read
loops on the same 5000-file fixture measured 304.227 ms and 553.646 ms respectively.
These are diagnostic samples, not C6 recall/latency results or proof of a single OS
cause. No source reads, alias checks or test thresholds were removed.

Reproduce the new functional scope from the repository root:

```powershell
pnpm exec vitest run packages/knowledge-factory/tests/trusted-search.test.ts packages/knowledge-factory/tests/baselines.test.ts packages/knowledge-factory/tests/fact-lookup.test.ts packages/knowledge-factory/tests/knowledge-index.test.ts packages/knowledge-factory/tests/project-facts.test.ts
pnpm exec vitest run --maxWorkers=1 --no-file-parallelism
pnpm run typecheck
pnpm run lint
pnpm run build
```

Remaining ticket acceptance includes T07 recovery without relaxing its threshold,
the measured C6 5000-document/~100 MB Recall@K/p95 benchmark, lookup latency/probe
measurements, remaining C1/C6/S02 coverage (including pitfall scope admission and
anchor hint/trimmed-change diagnostics), additional invalid/ambiguous evidence cases,
and cross-platform acceptance. No macOS acceptance or complete #19 result is claimed.
The gateway cleanup failure also prevents a green repository-wide acceptance result.

This is the user's requested reviewable pause. #19 remains open; all its changes
remain uncommitted and unpushed. The published #18 head is still `ec7659d`.

## Checkpoint 1 historical receipt

The sections below record the earlier checkpoint before this continuation. Its
remaining-scope list is historical; checkpoint 2's remaining acceptance is above.

## Implemented

- Multiple exact anchor candidates are unknown; no cached/first position is guessed.
  A single matching relocation remains fresh. Source Markdown remains intact.
- A dependency recheck exceeding five hops makes the affected node unknown, including
  otherwise fresh anchored nodes. The truncation reason remains available.
- Exact LF hashing preserves indentation and blank lines. CRLF/LF equivalents remain
  fresh; indentation or blank-line changes become stale. Trimmed hashes never override
  the exact baseline. Existing legacy `sha256` compatibility remains.
- Default retrieval admits only stable, fresh L2. Draft/deprecated, other layers,
  stale/unknown/updating, and conflicting metadata are excluded. Safety filtering
  occurs before the requested hit limit, so earlier unsafe matches cannot consume it.
- Explicit `mode: 'inspect'` exposes excluded hits with `exclusionReasons`; FTS and
  literal candidate scans have separate truncation flags. Existing index/tokenization
  fixtures and the search demo explicitly inspect their unvalidated sources.

## Public verification

The new `trusted-search.test.ts` uses `openKnowledgeIndex`, `directoryAnchorSource`,
refresh/search/freshness getters, real source files and an external SQLite cache.
The fixed multiline SHA-256 is independently specified. Existing freshness/index
regressions were updated to the intended explicit inspection behavior.

Checkpoint validation: four focused regressions and all 70 package tests pass.
Repository typecheck, lint, build and whitespace checks pass (exit 0). T07 measured
778.945 ms against the unchanged 1000 ms threshold. All 35 pre-existing changed
files remain byte-identical. Complete logs and the commit/preservation receipt are
retained under ignored `target/p1r19/` (10-final-package through 14-whitespace). The full repository suite passed
166 tests with one live skip at the committed #18 head; it is not a result for this
uncommitted #19 checkpoint.

Run from the repository root:

```powershell
pnpm exec vitest run packages/knowledge-factory/tests/trusted-search.test.ts
pnpm --filter @vane/knowledge-factory test
pnpm run typecheck
pnpm run lint
pnpm run build
```

## Remaining #19 scope

- Explicit L3 mount-snapshot preview/confirmation and admission, snapshot changes,
  pack isolation/overrides, and different workspace/source-version rechecks. Until
  that workflow exists, L3 is excluded with `mount:L3-unconfirmed`.
- Confirmed unanchored content/mount baselines and declared source/environment
  dependency rechecks, including pitfall applicability evidence.
- Derived `project_facts` lookup/invalidation and clear separation from later durable
  execution facts and approval records.
- Measured C6 Recall@K/p95, remaining C1/C6/S02 acceptance, full-suite completion and
  Windows/macOS evidence. No unmeasured metric or complete #19 acceptance is claimed.

This is the requested acceptance pause before dependent implementation. #19 remains
open; these changes are not pushed with the completed #18 commits.
