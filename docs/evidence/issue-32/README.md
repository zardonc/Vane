# #32 public workflow evidence

Engineering follows the 2026-12-30 development-first decision, current GitHub
#32/#17, the authoritative Agent-console acceptance matrix and ADR-0003.
Starting integration SHA: `c0cac204a64d6d981a4dbebb3f7990b8f1ec1b0a753a10cda164a997124df91a`.
No T02/H4b human acceptance or issue closure is implied.

## Reproduce

Use the pinned repository toolchains and `pnpm install --frozen-lockfile`.
On Windows, follow the primary `LOCAL-DEV-ENV.md` to resolve Cargo/MSVC and
select a unique final Cargo namespace under the public cache. The collector
honors `CARGO_TARGET_DIR`, reports effective intermediate/final directories,
and copies its own built `vane-mcp` to the existing test binary location.
No global cache deletion or toolchain change is required.

```text
node scripts/collect-phase1a-evidence.mjs
```

This runs native build/tests/Clippy/format, build/typecheck/lint/UI bundle,
**default `pnpm test`** with machine reporting, and diff checks once. Windows
libtest's heavy native processes use `RUST_TEST_THREADS=1`; Vitest uses its
existing Windows worker setting. The only Vitest discovery addition is
`apps/*/tests/**/*.test.ts`. Cleanup remains 5 s and CIM inventory 2.5 s.
Each failed command and zero collection remain failures. Compilation has its
own category and never counts as runtime verification.

For the single workbench/Replay demonstration, after building the native
binary and TypeScript dependencies:

```text
pnpm exec vitest run apps/daemon/tests/public-evidence.test.ts
```

The actual workbench client connects to daemon HTTP and WS. Two independently
owned synthetic Codex providers and descendants reach a TCP phase barrier
before either is released. The same public workflow checks scoped MCP, Worker
escalation refusal, stale manifest refusal, complete binary freeze, candidate
command exit 0/9, branch approval or pending preservation, physical descendant
stop, restart and main file/index preservation. A second Replay case kills
the daemon after a completed Run and checks exact identity/one-turn recovery.
A third stops two-round nonconvergence at arbitration with stale review CAS
rejected. These are reproducible client demonstrations, not a visual UI or
authenticated Agent acceptance claim.

## Evidence contract

`target/issue-32/receipt.json` contains actual command exits and logs/digests,
tool/configuration versions, source commit/file manifest, collected/pass/fail/
skip counts, assertion records, native binary digest, measured action p50/p95
with sample counts, scenario evidence paths/digests, conclusions and limits.
`scenarios/*/evidence.json` records actions/transitions, actual cwd, complete
execution/Workspace/native member identities, before/after main file/index
hashes, candidate commands/exits and physically stopped process IDs.
Percentiles are small-sample observed action latency, never a new SLO or old
T07 benchmark. The current T07 concerns repository downgrade.

After committing unchanged tested files, `node scripts/collect-phase1a-evidence.mjs
--seal` binds the receipt to the exact commit without rerunning the suite. It
refuses any file-manifest change. The evidence package remains ignored;
checked-in code and mapping make it reproducible without private archives.

[`scenarios.json`](scenarios.json) maps every current C/T/W/S category to actual
test files and explicitly defers later C5/C7/C8, desktop/main apply/Cron,
WIP/external lease and advanced trigger cases. Mapping is coverage scope, not
automatic full acceptance; overlapping tests are not summed twice. Existing
issue-28/29/30 evidence and `packages/orchestrator/tests/P1R-14-evidence.md`
remain source-specific historical evidence. The full current default run
rechecks those test files rather than adding their old counts to new results.

## Platform and safety limits

The Windows/macOS workflow is configured in
`.github/workflows/phase1a-evidence.yml`; configuration does not prove hosted
execution. See [CI checkout repair](ci-repair.md) for immutable head-only PR
checkout, actual source provenance and pending hosted verification.
This worktree can verify Windows runtime only. macOS, clean VM,
real authenticated Codex/ACP, user T02/H4b quality/cost decisions and later
phase acceptance remain unverified. Cooperative ownership/drift protection
is **not an OS sandbox**, and ACP code writes remain disabled.

The historical synthetic ACP stdio `cleanup_timeout` is not declared fixed.
Current HTTP/stdio reruns and the default suite provide fresh receipts; a
passing rerun does not establish an intermittent failure's root cause. Any
recurrence stays visible in failed assertion/log evidence.

Full-run repairs also replace obsolete worktree-create rejection with the
current draft-plus-unconfirmed-dispatch gate, bind positive/negative native
fixtures to the actually built binary digest, and observe startup plus stop
as separate phases in the delivery fixture. The 5 s native cleanup and 2.5 s
CIM limits are unchanged. Cleanup tests retain only safe public error-cause
metadata under `cleanup-diagnostics/` for any recurrence; retry success does
not erase the failing attempt or prove a root cause.

The first full default run collected **496: 487 passed, 7 failed, 2 skipped**
(exit 1, 1,616.99 s). Five failures were fixture contract/digest/readiness
problems; two were non-owned stdio cleanup timeouts (ACP `resume-error` and
concurrent close). The seven selected regressions subsequently passed;
148 other cases were unselected/skipped, not additional passes. Original
source/report/log hashes remain in ignored `full-first/`. The latest full
rerun, including any remaining failure, is reported in `receipt.json`.

Archives intentionally exclude credentials, live SQLite databases/WAL,
mutable copies, full Git object stores, native binaries/cache, providers and
other fixture source data. Only sanitized reports/logs and structured scenario
evidence are CI artifacts. Local fixtures are retained under ignored target
for diagnosis; no primary checkout or unrelated process/data is removed.
#26, #33 and #17 remain open for the later human decision.

The subsequent [default-suite repair notes](repair.md) describe the reproduced
cleanup/startup failures, retained evidence, scoped fresh CIM queries and stricter
source sealing. Final repair results live separately in ignored
`target/issue-32-repair/receipt.json`; earlier failed receipts remain historical.

## Integrated repair

The new dual-copy workflow reproduced `DELIVERY_PROTECTED_DRIFT` after the
first copy published valid artifact/candidate/branch refs. Protected digest
checks now recognize sibling deliveries from the same repository only when
each ref equals its immutable ledger-bound object SHA and manifest identity.
Unknown refs, missing/changed owned refs, user branches, source/index and
metadata drift remain protected. The public regression changes the sibling
branch to a different SHA, observes refusal, then restores it with exact ref
CAS. No arbitrary `refs/vane/*` exemption or weaker artifact CAS is added.
