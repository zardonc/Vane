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

## Independent review repairs (2026-12-29)

Repair work started clean at integration `00beb3cb7c9881e067c655479c0e25223e8f892a87aa627a2feaab517d5c7bc5`,
tree `91e02813736761772084c3ecffcb92f4c4ec0cef977f5f879e4c4e5e14e8055e`.
The complete independent Spec report (six findings) and Standards report (five
findings) remain separate inputs in the repair receipt. Overlapping ownership and
macOS-history findings share a fix, not a combined verdict.

The repair preserves historical member identities and checks their actual exit;
binds controllers to the durable six-field execution identity and actual Driver
runtime; retains the configured graceful interval after acknowledgement; replaces
the Replay/unrelated-process exercise with a real native-owned Codex adapter and
provider/service descendants; declares all three CLI Git staging dependencies;
and uses workspace-root sidecars plus the existing OS lock instead of writing a
global JSON ownership registry. The old global records remain preserved/read-only
pending daemon reconciliation. Records now use synchronized atomic replacement,
and native errors are stable, sanitized and operation-correlated. The duplicate TS
deadline predicate is shared while preserving boundary validation.

Additional public regressions cover rejecting a newer turn identity before actual
Driver dispatch and preserving owner discovery after a physical directory moves
between registered roots. The TS authority supplies that root inventory; the
native command scans bounded local sidecars by physical identity. Unknown/offline
inventory does not authorize takeover, and unregistered root migration is outside
this engineering evidence.

Causal red/green logs, complete commands, source patches, exact final tree/head
and the separate eleven-item resolution receipt are retained under ignored
`target/issue-27-review-fixes`. Initial historical command `indexTreeBeforeEdits`
fields describe the then-unmodified Git index; final validation `tree` fields are
actual working-source snapshots constructed using a private index. Retained older
`target/issue-27` evidence has not been reset or removed.

macOS has only static cross-target evidence in this repair. Its escaped-descendant
process test must run on a real macOS host. No OS sandbox/Git metadata enforcement,
arbitrary hidden-service control, automatic same-workspace takeover or power-loss
acceptance is claimed. R09/#26 human T02 remains deferred; production code_write,
R11 and R14 remain disabled. Repair completion does not close any issue or assert
human/platform acceptance.

Final repair validation is **not green**. Windows native validation passed 25
tests (9 locks and 16 runtime/process tests); its tested native source is identical
to the final repair source. TS build/lint, Rust format, Windows Clippy and macOS
all-target Clippy passed. The exact-source two-worker TS run returned 209 passed,
68 failed and 2 skipped: 22 existing cleanup failures, 44 daemon acceptance
failures, one owned-fixture RPC startup timeout and T07 at 1097.776 ms against the
unchanged 1000 ms limit. An earlier source tree passed 276 tests and 2 skips;
that result is not acceptance of this final source.

The final serial public Driver/process recheck returned 48 passed and 6 failed;
all six new runtime tests passed, while six existing native-contract tests failed
with `cleanup_inspection_failed`. The existing unowned cleanup algorithm matches
integration after local-alias/whitespace normalization. Its direct CIM dependency
probe timed out after 2620 ms with the unchanged 2500 ms budget. A bounded
two-worker recheck passed the owned-controller reconstruction and daemon startup
cases, but T07 still failed at 1419.122 ms. These observations do not establish
the cause of all full-suite failures or replace full-suite acceptance. Complete
failed logs and exact commands remain in `target/issue-27-review-fixes`; no
deadline, assertion, identity check or physical-stop guarantee was relaxed.
