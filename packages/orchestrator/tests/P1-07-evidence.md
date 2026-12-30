# P1-07 implementation evidence

Date: 2026-12-25. Issue #8, spec #1. The prepared clean branch
`t3/orchestrator-session-runtime` started at integration `4d39cf1` and was updated
by a fast-forward of the latest local integration to
`a15967f8d38919c71db3c2f4203cde23329de01b9b1ebe23e7b36698e371b07f`.
That includes #4's knowledge index and #7's optional-lifetime native contract.

The user had approved the runtime ledger/RunnerRegistry/SessionManager public
seams with real temporary SQLite and injected Replay. The TDD skill and its
`tests.md`/`mocking.md` guidance were read before the first test. Each slice below
was run red before its implementation, then green. Tests use the public exports,
real file reopen, real Replay lifecycle/events, and boundary handle observations;
they do not inspect private methods or bypass the ledger with direct SQL queries.

| Slice | Observed red failure | Green milestone |
| --- | --- | --- |
| Real runtime reopen/settings | `RuntimeStore is not a constructor` | 1 test |
| Runner CRUD/defaults/reopen | `RunnerRegistry is not a constructor` | 2 tests |
| Task isolation/idle resume | `SessionManager is not a constructor` | 3 tests |
| Native ratio + handoff | Missing `context_limit` and injected handoff | 4 tests |
| Chinese/ASCII estimation | Both missed rotation | 6 tests |
| Compaction/truncation | Missing `provider_compaction` despite zero occupancy | 8 tests |
| Default Turn cap | Twenty-first Run still reused the old Session | 9 tests |
| Librarian freshness | Second Run reused the first Session | 10 tests |
| Tainted non-reuse reason | Fresh Run omitted `session_tainted` | 11 tests |
| Waiting-human policy | Both policy variants stayed running instead of waiting | 14 tests, including queued capacity release |
| Reset/configuration switch/reopen | Missing reset/switch/lost reasons and handoff | 17 tests |
| Restart accounting | Missing `recoverAfterRestart` | 18 tests |
| Unconsumed Turn shutdown | Two occupied slots remained after handles closed | 25 tests, including optional-usage/hard-budget regressions |
| Actual Driver interruption | Missing `interruptRun` | 26 tests; late approval leaves terminal state unchanged |
| Partially consumed stream shutdown | Stream still emitted after manager close | 27 tests |
| Supporting tables | Missing `addTaskEdge` | 28 tests |
| Archived bindings/status | Rebinding a Session did not throw | 32 tests, including two-connection admission and transactional rollback |
| Steering port | Missing `steerRun` | 33 tests |
| Stream failure classification | Broken Replay usage recorded interrupted instead of failed | 35 tests, including genuine resume rejection |
| Persistent Driver ID / immutable Run | Driver ID absent; changing Run Task did not throw | 35 tests with strengthened existing boundary assertions |

The first interruption red run also exposed a pending test stream teardown error.
The implemented interruption/stream-close path resolves that teardown; final
runs report no unhandled errors. Existing dependencies required workspace install;
no dependency versions, lockfile or root configuration changed. The demo's first
lint run found an unsafe-finally throw; its verified directory cleanup helper now
passes lint.

## Validation

- Before implementation, the original complete suite passed **43 tests**.
- `pnpm --filter @vane/orchestrator test`: **35 passed** in two files
  (`runtime.test.ts`: 3, `session.test.ts`: 32).
- Root `pnpm test`: **120 passed, 1 skipped**, 11 passed files and one skipped
  file. The skipped test is the existing opt-in native live test; no external
  agent/model run was enabled for this task. All original 43 tests remain.
- Root typecheck, lint and build pass. `git diff --check` passes.
- `demo:session` exits 0 with the exact all-success JSON in
  `src/session/README.md`, including `context_limit`, `runner_full`, rotated
  history, delivered handoff, zero final slots and closed handles.

ADR-0001's five required invariants are covered by Task isolation; idle reuse and
tainted exclusion; native/estimated/Turn/compaction rotation with handoff and
actual close observations; Librarian fresh Sessions; and full/waiting-human/
pending-review slot behavior. The write-lock half of the fifth invariant is
explicitly reserved for #9, as authorized by the parent brief.

Reopen tests preserve Project/Task bindings, Runner configuration, supporting
metadata, Run identity/status/handoff and Session history. They prove that missing
Driver-owned handles cause fresh Sessions, not invented restoration. Explicit
restart recovery handles abandoned reservations only after the former owner has
stopped. Native process restoration, production single-writer ownership, Task
state transitions, daemon behavior and user stage acceptance are not claimed.

All own changes are confined to `packages/orchestrator`: public implementation,
tests/evidence, README and two package scripts. No child, parent-branch mutation,
push, PR, issue closure, downstream engine, or user-data cleanup was performed.
