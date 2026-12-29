# PR #16 follow-up review repair

Review baseline: merge base `3c577992062ebeb7fced61cc3046ba407d8aef60b27efbbe58029b853f276985`,
reviewed head `2000fd6`. Initial repair: `93a0023`.
Final code/test repair: `3be41b92959391c826d93c6fea94d3c666cb4f04129e344bd6d6eb6fc772f9c4`.
The supplied Standards and Spec findings remain separate below.

## Standards dispositions

| Original finding | Disposition |
| --- | --- |
| S1: inconsistent ExecutionIdentity schema | All six fields are required by TypeScript, HTTP schemas, public Driver dispatch/equality and native start. Missing identities/fields fail before launch. Legacy records remain readable for recovery and cannot authorize dispatch. |
| S2: unavailable approval documentation and dead error code | The daemon README describes management-only identity-bound knowledge approval; the obsolete error allowance is removed. |
| S3: raw Task exception persistence | Preparation, superseded execution, deadline and stop failures use fixed categories and correlation IDs. Task state and audit retain the same correlation. Untrusted terminal failure reasons are normalized. |
| S4: absent workspaces table | Retained phase boundary: the current sub-phase does not implement the full Workspace lifecycle. GLOSSARY.md and ADR-0003 retain the subsequent platform/lifecycle gate. |
| S5: pending_review_changes compatibility | Retained phase boundary: the Session contract documents the legacy status; no additional write authority or Workspace lifecycle is inferred. |
| M1: startDaemon responsibilities | Task/Runner routes, proposal/initialization routes, HTTP parsing/error mapping and static/CSP serving are separated into dedicated modules. |
| M2: duplicated helpers | Gateway protocol/runtime snapshots share a cycle-safe freeze helper. Native inventories and typed safe faults share helpers. Factory freezing remains independent under its documented dependency boundary. |
| M3: repeated execution states | One typed isExecutingRun predicate serves ledger reservation, retirement, recovery, Session reconciliation and daemon lifecycle. |
| M4: repeated TaskBinding casts | Optional managed identity/revision metadata is documented on the binding type; both repeated structural casts are removed. |
| M5: disabled-purpose generality | RuntimeStart advertises engineering only. Untrusted code_write requests still fail at the runtime gate. |

## Spec dispositions

| Original finding | Disposition |
| --- | --- |
| F1: UI scope/default search/preempt omissions | The Context Pill supplies paths/tools/error to both preview and actual task creation. Search defaults to stable+fresh admission with an explicit inspect selector. Dispatch exposes immediate, batch and five-second cancelable preempt modes. |
| F2: legacy factory batch authority | Production mutation methods and WriteBatch exports are removed; historical producers are test-only fixtures. Read-only pending-scope/result access and cache-independent preservation remain. |
| F3: unconstrained trigger metadata | HTTP and Task creation accept only bounded manual/runbook/cron/hook source descriptors with optional sourceId. No trigger engine is added. |
| F4: raw regex dependency exclusions | JavaScript syntax and resolved lexical bindings determine dependencies. Comments, strings, arrays and closed helpers remain eligible. Loops/switch cases and static blocks have distinct scopes; non-simple parameter initializers cannot see body variables; unrelated same-name bindings do not escape a test alias. Reflection/evaluator access, root CommonJS-wrapper declarations, dynamic import, ambient input, opaque loaders and uncovered file/package resolution stay unknown. |
| F5: stale running checkpoint after release error | After attempted termination, failed release persists unknown to the record and sidecar with no stopped/takeover claim. |

## Causal feedback loops

Before repairs, the schema/public-index tests reported missing expectedTurnId
accepted and beginWriteBatch still present. Task preparation/interruption fixtures
reported the synthetic private error in persisted diagnostics. These assertions
exercise actual schema, index and TaskService boundaries.

The source-coverage command failed on inert comment/string text and array helpers;
it retained negative cases for real ambient inputs, loader aliases and unrelated
lexical bindings. Actual daemon/Node completion fixtures then verify positive
counts, fresh grading and invalidation after environment changes.

Independent re-reviews of `93a0023` found loop bindings leaking into the enclosing
scope and test aliases being compared by name instead of their resolved binding.
The follow-up command `pnpm exec vitest run apps/daemon/src/execution-source.test.ts
--maxWorkers=1` produced 10 failures and 8 passes before the lexical repair.
Those failures cover loop/switch leakage, same-name helper/block aliases, root
CommonJS-wrapper declarations and unsupported dynamic imports. Shared AST-child
enumeration removes the separate traversal duplication finding.

After repair, the source/Driver/historical-factory boundary command passes 72
tests across five files. Three new real daemon/Node fixtures verify that a test
alias with a same-name helper parameter is eligible and invalidates after an
environment change, while loop-local require/process names cannot hide actual
external inputs. The loader case changes the external file and retains unknown.

Re-reviews of `0e4358e` then found two additional scope defects: non-simple
parameter initializers incorrectly saw body var bindings, and static-block var
and let bindings leaked into the enclosing scope. Those minimized tests failed
2 cases with 18 passing before repair. A reflective constructor lookup also
escaped direct-member filtering; its minimized test failed with 20 passing.
Parameter/body environments and static-block lexical/var scopes are now
separate, and reflective evaluator access conservatively stays unknown. The
Driver README's remaining four-field description now says six fields.

At the final repaired source, 24 targeted cases across source analysis and real
daemon/Node execution pass. Actual passing executions with a parameter-loader,
static ambient access or reflective process access retain observed/unknown;
changing the external parameter input does not turn its receipt fresh. Additional
source controls preserve closed default-parameter helpers and ordinary Object
keys while covering both static let and var. They are included in the final suite.

A replacement source-only Spec review of `1cb41c3` found that object-pattern
properties bypassed the member-access reflection check. Its minimized source
test failed with 23 passing before the repair. Property-name resolution and the
same unsupported-property fence now cover both member reads and object-pattern
reads, including aliased/computed properties. Ordinary local destructuring
remains covered. The final focused command passes 28 cases: 27 source cases and
one real daemon/Node receipt where a passing destructured-property execution
stays observed/unknown. The earlier 24-case command describes the prior test set.

The native failed-release fixture terminates the exact suspended child through
its process handle, then calls the real release protocol. Before repair the
response is an error while the durable phase is running; after repair both
record and sidecar say unknown. The reproduction takes less than a second after
native compilation and needs no failure injection in production code.

Real workbench tests drive the same UI and daemon. They assert posted scope,
default/inspect search requests, preempt countdown and cancellation; unavailable
controls initially fail their DOM locators. Driver tests independently reject
incomplete identities even when both caller objects omit the same field.

For the runtime defects, the competing explanations were boundary normalization,
Driver-originated failure text or persistence loss; raw exception branches caused
the diagnostic leak. For observations, raw token filters, callback coverage or
snapshot resolution were distinguished by closed-source fixtures: inert text was
misclassified before syntax analysis. For native release, the successful running
checkpoint plus failed release and unchanged record distinguish the omitted error
checkpoint from a failed initial persist. Contract/documentation mismatches and
phase-scoped refactoring were directly checked against authoritative definitions;
they do not need an instrumentation or speculative diagnosis phase.

## Verification and limits

Initial fast boundary checks pass 16 tests and historical compatibility checks
pass 20 tests. Workbench search/preempt and scope/actual Run checks pass. Build
and lint pass after the final lexical/test changes. Rust formatting, Windows
all-target Clippy and macOS cross-target all-target Clippy pass at `93a0023`;
native source, Cargo manifests/lockfile and pinned toolchain are identical at
`3be41b9`. Windows native tests pass 29 tests (9 locks, 20 runtime).
The retained native executable SHA-256 is
`5B18410646C882314BB4653D89C0B98AA1E7E40576DFA574D4D3E40E0AF00E8A`.

The first complete native attempt had one stop-confirmation failure; its isolated
reproduction and a subsequent complete run passed. The failed evidence is retained;
the later success does not establish its original cause. The first complete TS
run at `93a0023` produced 301 passes, 3 failures and 2 skips. The failures were
an obsolete optional-identity fixture, a remaining legacy producer using the
retired public write API, and an omitted applyUpdating import in the test-only
writer. Fixtures now use the complete identity and historical adapter, and the
secondary fixture database preserves foreign-key enforcement. Existing stale
notification and rollback/reopen assertions remain intact.

The intermediate `pnpm test -- --maxWorkers=2` run on `0e4358e` exits 0:
317 passed, 2 skipped; 31 files passed, 1 skipped (32 total). Duration is
417.59 seconds. T07 is 822.587 ms, retaining the 5,000-document workload,
single-document/anchor-relocation change and 1,000 ms threshold. The command
also rebuilds the shared workbench bundle successfully. This establishes
acceptance with the recorded worker limit, not default-concurrency acceptance.

The full `1cb41c3` run produced 320 passes, 5 failures and 2 skips in 462.98
seconds. All failures came from legacy stdio process cleanup:
cleanup_inspection_failed or cleanup_timeout in the MCP selection,
abandoned-stream and malformed-message cases. The isolated five-case command
then passed all five in 10.37 seconds. This recovery does not establish the
original full-load cause; the failed full log is retained without weakening any
cleanup assertion or deadline.

The final `pnpm test -- --maxWorkers=2` suite on `3be41b9` exits 0:
330 passed, 2 skipped; 31 files passed, 1 skipped (32 total). Duration is
401.76 seconds. T07 is 712.669 ms with the unchanged 5,000-document workload
and 1,000 ms threshold. The shared workbench bundle rebuilds successfully.
The earlier failed full suite and its focused recovery remain separate evidence;
this passing run does not establish the earlier cleanup-failure cause.
Two fresh review attempts were stopped by the service's content-risk screening;
replacement reviews use source inspection and existing captured regressions only.

Final independent Spec review at `3be41b9`: F1-F5 resolved for the inspected
cases, zero confirmed remaining findings. It inspected source and captured
regressions without running tests, creating executable demonstrations or
reviewing the Standards axis. General JavaScript coverage and the retained
platform/lifecycle/human gates are outside this bounded disposition.

Final independent Standards review at `3be41b9`: S1-S3 and M1-M5 resolved;
S4/S5 retain their documented phase/compatibility allowances. Zero confirmed
remaining documented violations or baseline smell findings. It inspected the
repair diffs, contracts and captured regressions without executing tests or
reassessing the Spec axis. Both final reviews used fresh independent contexts;
their conclusions are separate from the parent-owned full-suite result.

The final publication commit adds only this evidence document to the tested
`3be41b9` tree. Production code, tests and native configuration remain identical;
the exact published SHA is recorded in the PR body. The workbench bundle warning
about a chunk over 500 kB remains non-fatal; no bundle-size acceptance is claimed.

Complete command logs and binary/source receipts are retained under ignored
target/pr-16-followup. Earlier repair evidence is preserved. No temporary debug
instrumentation is used; accidentally emitted fixture JS/declarations were removed.

Real macOS execution, default-concurrency acceptance and human #26 T02 remain
unverified/deferred. Production code_write, R11 and R14 remain disabled. The PR
stays a draft; this repair does not close those gates.
