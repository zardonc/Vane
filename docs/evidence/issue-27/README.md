# P1R-10 owned process control

Pre-agreed seams (recorded before implementation):

- `vane-mcp runtime` / `RuntimePlatformPort`: real launch, durable starting identity, release, identity-safe stop and reconciliation; proves the executing host only, not a sandbox or human R09 decision.
- Real multiprocess fixtures through that CLI: Job/group inheritance, descendant/service exit, owner loss and stale birth identities; does not prove arbitrary hostile programs, power loss or absent macOS hardware.
- Public `AgentDriver` control contract: fence dispatch and late receipts before bounded interrupt/escalation; protocol interruption alone does not prove physical exit.

Production code-write dispatch remains disabled. R09 / #26 and T02 are deferred human decisions, and R11/R14 are outside this change. No new acceptance thresholds are introduced.

Complete local commands, logs, fixture records and commit/tree receipt are retained under ignored `target/issue-27`. macOS evidence must come from a real macOS host; Windows results cannot be substituted.

## Recovery validation (2026-12-29)

The retained implementation was resumed without resetting files or removing old logs.
The current `feat/phase-1-foundation` tip was merged into the child (already up to date
at `82e3b9c10d1632c616cbc1afe4f67a55dedde97da9af4f6c6a8c9fa2676365a2`).

Windows native validation passed 9 existing lock tests and 11 real process tests.
The process tests cover durable suspended launch, same-directory exclusion across
record paths, actual nested Jobs and denied breakaway, owner crash, descendants
and TCP service after root exit, stale birth/owner/boot identities, a protected PID,
record failure and preservation of an unrelated live service. Stale-birth testing
simulates the identity mismatch; it does not force an actual OS PID reuse.

The Node descendant fixture explicitly detaches its child on Windows while retaining
Job membership; service and root-exit barriers prove the descendant is alive before
stop. A minimal standalone Rust fixture calls real `CreateProcessW` with
`CREATE_BREAKAWAY_FROM_JOB`, avoiding PowerShell/libtest startup stalls. Both keep
the original five-second fixture barrier and physical-stop assertions. Earlier failing
runs remain in `target/issue-27/recovery-*.log`.

The public platform/AgentDriver focused suite passed 11 tests. Native formatting,
clippy, build, TS build, typecheck, lint and UI bundling passed. The full TS suite passed with 273 tests passed and 2 skipped (26 files passed, 1 skipped),
using `pnpm exec vitest run --maxWorkers=2`; T07 measured 666.302 ms with the original
1,000 ms assertion. This verifies the bounded-worker command, not a rerun of the earlier
default-concurrency failure. Commands, source tree, binary hash and final commit are recorded in the ignored
`target/issue-27/receipt.json` and `receipt.md`.

macOS `aarch64-apple-darwin` all-target check and clippy passed from Windows. This is
static validation only: real macOS group inheritance, escaped services, birth identity
and owner-loss behavior remain unaccepted. No real sandbox or Git metadata write
protection is implemented; capabilities explicitly report those limits. Stop includes
container members and explicitly registered service identities, not arbitrary hidden
external processes. A failed/unknown stop never grants takeover or cleanup. Persistent
workspace discovery intentionally requires later daemon reconciliation even after a
confirmed stop; this change does not implement automatic same-workspace recovery.

R09/#26 human T02 acceptance remains deferred. Production `code_write`, R11 and R14
remain closed. This receipt records implementation and engineering evidence, not human
acceptance of the complete cross-platform writing gate.