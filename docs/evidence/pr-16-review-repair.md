# PR #16 two-axis review repair

Reviewed hosted source: `509a42a`. Proposed production source: `95f6657`.
This repair retains `59e6fe2` and adds the actual task-context recall correction.
The independent review reported three Standards findings and four Spec findings;
overlapping concerns remain separate findings in each axis.

## Repairs

| Finding | Resulting behavior |
| --- | --- |
| Shared stopping fence | Every controller sees the shared fence before protocol interruption begins. |
| Late inspection | Response generations prevent an inspection issued before stop from restoring dispatch eligibility. |
| Missing registered inventory | Missing `.meta` in a registered recovery root returns unknown before owner artifacts or execution are admitted. |
| Actual task recall | Tasks persist optional knowledge query/scope/Pin/Mute; the daemon forwards them and admits only eligible scoped pitfalls matched by the goal or declared scope. |

The Context Pill forwards its query/Pin/Mute choices into task creation. Scope
selection keeps the existing lifecycle, freshness, ambiguity, mute and byte-budget
exclusions. Natural task goals are applicability evidence, not a single FTS query;
explicit search keeps the existing 512-unit and 32-word limits. The preview goal
limit matches the existing Task goal limit. This does not mark Agent claims verified.

## Causal regression evidence

Three new real-daemon/actual-Codex-protocol fixtures capture the delivered prompt.
At the unmodified implementation they all fail: tool/error-scoped advice is absent,
and a path-scoped task cannot carry its retrieval conditions. After repair they
pass for `node:test`, `E_DATABASE_LOCKED` and `packages/db/**`; changing the source
excludes the same previously approved advice from a subsequent task.

The focused recall/context/selector command passes 8 tests. Existing public Driver
regressions cover shared controller fences and late inspections. Real native
fixtures cover relocated Workspaces with missing prior inventory and intact empty
registered roots. Windows native verification passes 27 tests (9 locks, 18 runtime).
Build, lint, UI bundle, Rust format, Windows Clippy and macOS cross-target Clippy pass.

The complete Windows command `pnpm test -- --maxWorkers=2` also bundles the shared
UI and passes 282 tests with 2 skips (26 files passed, 1 skipped), in 351.92 seconds.
The executing Vitest process had two direct workers. T07 measured 380.326 ms for
the unchanged 5,000-document path and 1,000 ms assertion. This verifies the recorded
command, not default-concurrency acceptance or the cause of historical failures.

Fresh independent re-reviews of `509a42a..95f6657` report:

- Standards: S1/S2/S3 resolved; zero remaining/new documented or heuristic findings.
- Spec: F1/F2/F3/F4 resolved; zero remaining/new findings.

The reviews independently inspect code and regressions; command results come from
the parent verification. The final publication commit changes documentation only;
production code and tests are identical to the tested/reviewed `95f6657` source.
Complete commands, logs, native binary hash and final head receipt are retained
under ignored `target/pr-16-repair/`; previous review/repair evidence is preserved.

## Remaining boundaries

Real macOS execution and default-concurrency acceptance are not established by
Windows/static checks. Human #26 T02 remains deferred; production code_write and
R11/R14 remain disabled. This repair does not close the cross-platform or human
gates. The PR remains a draft.
