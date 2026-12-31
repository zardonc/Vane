# Default-suite repair

This repair retains engineering commit
`a4e9388f5f8356b8e1d1752c508e7a9543aaefc790510a4aa7a9509f9eb065c4`
and its public HTTP/WS/MCP, workbench, native CLI and protected-delivery
regressions. The historical default result remains failed: 496 collected,
431 passed, 63 failed, 2 skipped, command exit 1. Selected historical reruns
are not full-suite acceptance.

## Reproduction and fix

After frozen dependency installation, compile packages with `pnpm build`
and build the current `vane-mcp` into an independent Cargo target namespace.
Copy that exact binary to `target/debug` for existing fixtures. Resolve Cargo
with `rustup which cargo`, keep its directory first on PATH and record effective
target/intermediate paths; no shared cache deletion or toolchain replacement.

```text
pnpm exec vitest run packages/agent-gateway/tests/native-contract.test.ts -t "ACP honors advertised resume support"
pnpm exec vitest run apps/daemon/src/acceptance.test.ts -t "manual initialization defaults off"
pnpm exec vitest run apps/daemon/src/dispatch-routes.test.ts -t "two public daemon Tasks"
```

The three ACP resume cases reproduced fresh CIM inventory timeouts through the
real stdio driver outside the restricted execution boundary. Enumerating every
system process made unrelated process/provider work part of each close. Fresh
PID/parent-filtered queries completed in the bounded probe where full-system
queries failed. The transport now queries the actual supervisor tree, discovers
each generation before terminating its live root, and queries only captured
PIDs when verifying inaccessible members. Every inspection obtains a new OS
snapshot. Same-turn sharing is confined to identical queries; an already started
or completed query is never reused.

The 2,500 ms CIM deadline, 5,000 ms cleanup fence, failure retry semantics,
unknown-cohort preservation and native OS identity/admission/physical-stop
guards remain in force. A public multigeneration stdio regression announces
real provider/descendant PIDs and verifies physical absence after close. The
existing error-output, unavailable-query, lost-root, inaccessible-member and
freshness regressions remain included.

The initial fresh-worktree daemon attempt collected zero tests because package
exports were not yet compiled. That failed attempt is retained separately. A
compiled daemon attempt also reproduced the historical startup error; inspection
identified the private-directory ACL verification subprocess as its failing
startup step. Actual ACL inspection showed the intended single user grant.
Neither a later successful startup nor the inventory improvement establishes
that every possible ACL/startup failure has been fixed. Final default-suite
results, not selected successes, determine this repair's acceptance.

## Receipt and source identity

The collector records both `exit` and `exitCode`, test-report success and suite
failures, collected/pass/fail/skip counts and original sanitized logs. Failed
commands, missing/zero collection, failed report status and source changes
during checks prevent success. Sealing also refuses differing before/after
source manifests. The public seal regression checks refusal without modifying
the receipt, then exact-commit sealing of unchanged source. An existing receipt
or test report refuses an overwrite before checks start.

Set `VANE_EVIDENCE_OUTPUT_DIR=target/issue-32-repair` for a fresh final run of
`node scripts/collect-phase1a-evidence.mjs`; use an unused subdirectory for any
later run. This does not change default Vitest concurrency or timeouts. Public
scenario fixtures keep their existing ignored `target/issue-32/scenarios`
locations. The final ignored receipt binds actual command exits, exact source,
native binary and Cargo paths. After committing unchanged checked files, run
the same collector with `--seal` and the same output directory.

The first repaired full default run collected 498: 496 passed, 0 failed and
2 skipped, command exit 0 (1,360.79 s). Standard checks also exited 0, and all
three public scenarios produced passing evidence. The collector correctly
remained failed because its alternate output namespace discovered zero public
scenario files. Discovery now uses the fixtures' canonical scenario directory,
and each enriched scenario points to its actual receipt. The first full report
and failed collector receipt are preserved under `first-full.*`; the final tree
is checked again in an unused output directory. This first result is not added
to the final run's counts.

Retain historical receipts, complete JSON/logs and all failed/live fixture
directories. A missing path match alone does not prove physical descendant
absence; archive actual ownership and process birth identities and disclose any
unverified cohort. Do not archive credentials, live databases/WAL, mutable
copies, complete Git stores, native caches/binaries or raw provider content.
Only task-owned processes may be stopped. No primary checkout mutation, push,
issue closure or worktree removal is part of this repair.

Configured Windows/macOS CI remains unverified until the parent pushes and
observes it. macOS runtime, real authenticated Agent, clean VM and human T02/H4b
evidence remain unverified; #26/#33/#17 remain open. WIP, external leases, main
apply and Electron are deferred. Cooperative protection is not an OS sandbox;
ACP code writes remain disabled. Every genuine final skip is reported by name
in the ignored receipt; historical targeted counts are never added to it.
