# PR #16 round-three repair evidence

Date: 2026-12-29. Review point: `8820a493` relative to `main` at
`3c577992062ebeb7fced61cc3046ba407d8aef60b27efbbe58029b853f276985`.
The repair preserves the subsequent `0651128` route/fixture fixes and the
user's `da1cafd` development-workflow documentation commit.

Code/test commit:
`03fd74624db5d5e37231ccf13f45c74e2e41e2c25da4f369aab3376f8145f958`.
The publication commit adds only this evidence document to that source tree.

## Five confirmed P2 repairs

- Codex identifies supported server-request methods before decoding parameters.
  Unknown requests receive an unsupported-method response and the active turn
  continues. Missing, null, array and scalar parameter cases are covered;
  malformed supported approval requests still fail strictly.
- Approval retries compare execution identity with `sameExecutionIdentity` and
  compare the artifact digest, target digest and approval-request ID by field.
  Reordered approvals work after effective approval and index-failure recovery;
  reusing an ID for a different proposal remains rejected.
- New knowledge requires a legal non-null OKF concept key before proposal
  creation and again before approved replacement, including historical proposals.
  Missing, empty, whitespace and numeric types cannot overwrite a valid target
  or trigger indexing. Nonempty custom types remain legal; `index.md`/`log.md`
  are not concepts. Manifest and managed-instructions target exemptions remain.
- Session HTTP/MCP knowledge queries use the Task's `workspace.sourceCwd`, with
  `task.cwd` as the legacy fallback. The real external-proposal regression checks
  management/Session agreement and staleness after an actual source change.
- Pitfall alternatives use concept identity and declared override relationships,
  without treating shared applicability scope as mutual exclusion. Independent
  complementary cards are both searched and injected; the existing same-concept
  alternative regression remains passing.

Regressions are in `native-contract.test.ts`, `native-peer.ts`,
`proposals-review.test.ts` and daemon `acceptance.test.ts`. The implementation
contract is updated in `docs/implementation-24-25.md`.

## Validation

Complete local logs are preserved under ignored `target/pr-16-round3`.

- Before repairs, the targeted reproduction failed 13 cases across all five
  findings in 11.19 seconds (`red.log`). The initial repaired run passed 14
  selected cases in 11.86 seconds (`green.log`).
- Final targeted regressions passed 18 cases in 15.27 seconds, exit 0
  (`targeted.log`), including strict supported-request validation, non-concept
  paths and the existing same-concept alternative guard.
- TypeScript build, shared UI bundle, lint and `git diff --check` passed
  (`build-final.log`, `bundle.log`, `lint-final.log`, `diff-check.log`).
- Rust format check and Windows all-target Clippy with warnings denied passed
  (`rust-format-check.log`, `clippy-windows-1.log`).
- The first full Vitest run completed with 348 passed, 1 failed and 2 skipped,
  exit 1 in 397.64 seconds (`full-vitest.log`). The failure was the existing
  native Session startup wall-clock quota test: stop evidence was unknown,
  rather than confirmed. Its isolated rerun passed in 9.38 seconds
  (`quota-recheck.log`); that rerun does not replace the full-run failure.
- First-run T07 was 372.488 ms with 5,000 documents. The workload and 1,000 ms
  assertion were preserved.
- Final full Vitest recheck passed 349 tests with 2 skipped: 32 files passed and
  one skipped, exit 0 in 575.85 seconds (`full-vitest-recheck.log`). Its T07 was
  672.479 ms with the same 5,000-document workload and 1,000 ms assertion. The
  source tree was unchanged between the failing and passing full runs; this
  result does not explain or erase the earlier native stop failure.

The targeted command selects the gateway native contract, proposal review and
daemon acceptance files, with `--maxWorkers=2`. Full Vitest uses
`pnpm exec vitest run --maxWorkers=2` after the shared UI bundle, without a literal
argument separator. Freshness performance remains in its existing ordered
project after correctness fixtures finish.

## Native stop validation remains intermittent

Selected Cargo:
`C:/Users/inthe/.rustup/toolchains/1.99.1-x86_64-pc-windows-msvc/bin/cargo.exe`.
MSVC was initialized and the temporary PATH restored. Existing target directories,
shared build cache and user review evidence were preserved.

- Initial default and serial `cargo test --locked -p vane-mcp` both passed
  30 tests: one unit, nine locks and twenty runtime cases
  (`native-default-1.log`, `native-serial.log`).
- The second default run passed 30 tests (`native-default-2.log`).
- The third default run failed `stale_birth_and_owner_never_kill_a_live_writer`
  at the final stop assertion: `writerStopped` was false. It passed 29 tests and
  failed one, exit 101 (`native-default-3.log`). This differs from the user's
  earlier selected-CLI staging stop failure and does not establish a common cause.
- Response diagnostics were added to the two relevant native stop assertions;
  asserted values and deadlines remain unchanged. With these diagnostics, three
  default-concurrency runtime-only runs each passed 20 tests
  (`diagnostic-runtime-1.log` through `diagnostic-runtime-3.log`).

No native production code was changed. Initial full/serial native runs preceded
the assertion-message additions; later runtime-only runs exercised the final
test tree. Source inspection and bounded reruns have not established the cause
of the intermittent stop evidence. Passing serial, isolated or later runtime
results do not establish default-concurrency acceptance.

## Independent source review

A fresh independent Standards reviewer inspected the repair delta from
`8820a493` through `03fd746`, including the initially untracked proposal tests.
It reported zero documented-standard breaches and zero actionable Fowler
judgement calls. The five repairs and the retained initialization, identity,
override and legacy-source boundaries were traced in source
(`standards-final.md`). No tests or servers were run by the reviewer.

The initial Standards attempt and three fresh Spec attempts failed before
reviewing with `429 Too Many Requests` after the provider retry limit. The
successful Standards retry is not a substitute for an independent Spec review.
Parent source inspection and regression results support the five bounded
repairs; an independent Spec conclusion is unavailable for this round.

## Remaining gates

Default-concurrency native acceptance, real macOS execution and human #26 T02
remain open. Production code_write, R11 and R14 remain disabled. This repair does
not close the platform/human issues or claim complete spec #17 acceptance.
PR #16 stays open and non-draft; it is not merged. Local validation does not
establish hosted CI success. The final hosted SHA, body, state and checks are
read back after publication and recorded locally in `hosted-receipt.json`.
