# T07 incremental refresh performance fix

Date: 2026-12-28. Base: `c001b6b2bd837b16bf1288325a8275b601750fde2c77f9120280ef391afe484f`.
This receipt is committed with the implementation and documentation.

## Workload and measured bottleneck

The existing public `KnowledgeIndex.refresh()` test is unchanged: 5,000 actual
bilingual Markdown documents, one changed document and one actual source-anchor
relocation. Initial population stays outside the timer. Discovery, complete reads,
hashing, changed-document parsing/indexing and anchor/graph refresh remain timed,
with the original 1,000 ms threshold and correctness assertions.

The preceding default full-suite recheck failed only T07 at **1,103.266 ms**
(`target/review-fix-full-recheck.log`: 220 passed, two skipped, one failed).
The unchanged isolated baseline passed narrowly at **982.005 ms**
(`target/t07-baseline.log`); that isolated recovery was not treated as a fix.

Temporary instrumentation of the unchanged test measured **988.062 ms** overall:
directory metadata discovery **363.099 ms**, file reads **493.336 ms**, source
snapshot **856.535 ms**. Hashing, evidence capture, incremental indexing and
freshness updates together accounted for approximately **128 ms**.
Instrumentation was restored before validation and is absent from tracked code.

A strict byte-decoding-only experiment was slower and failed at **1,084.386 ms**
(`target/t07-profile-buffer.log`); it was replaced by the descriptor approach.

## Implementation

Directory traversal inspects current directory entries and rejects links. Mounted
and traversed directory roots retain their `lstat` checks. For each Markdown file,
the adapter opens one descriptor, validates regular-file type and hard-link count
with `fstat`, reads and strictly decodes the complete bytes through that same
descriptor, and closes it in `finally`. Supported platforms also use no-follow
and nonblocking open flags. This avoids a separate per-file path metadata lookup.
Every snapshot still performs current filesystem discovery and reads every file;
there is no timestamp, size or source-content cache.

The profiled implementation measured **822.564 ms** overall, with source snapshot
**725.916 ms** (`target/t07-profile-descriptor.log`). These are measurements on
this Windows host, not a throughput guarantee under concurrent workloads.
Node filesystem descriptor ownership, `fstatSync`, `closeSync` and platform flag
availability were checked against primary Node.js source/docs through Context7.

## Validation

- Targeted snapshot/encoding, importer/link, index, evidence-capture and complete
  freshness regressions: **36 passed**, T07 **788.690 ms**
  (`target/t07-targeted.log`).
- `pnpm typecheck`: passed (`target/t07-typecheck.log`).
- `pnpm lint`: passed (`target/t07-lint.log`).
- Default **`pnpm test`**, including the shared UI production bundle:
  **221 passed, two skipped, zero failures**, 25 files passed and one skipped;
  T07 **713.378 ms**, duration **97.03 s** (`target/t07-fixed-full.log`).
- `git diff --check`: passed. Vitest scheduling and T07 assertions are unchanged.

The two existing skips are real macOS bootstrap acceptance on this Windows host
and the opt-in live Agent test. The earlier Codex cleanup timeout is retained in
`target/review-fix-final-full.log`; its cause remains unexplained. That case passed
in the preceding recheck and in this fixed default full run.
