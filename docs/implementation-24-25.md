# #24/#25 implementation under spec #17

The implementation covers the Phase 1A-0 read-only and single-file scope of both
tickets. The authority is #17 and ADR-0003. Tickets remain open for handoff;
code-writing Workspaces and larger approval batches retain their separate gates.

## Task dispatch, quotas and handoff

Management clients create Tasks through `POST /api/tasks`, register Runners
through `/api/runners`, and use dispatch/stop/answer/continue/review/budget/revise/
reconcile actions. The shared four-panel workbench includes these controls.

Task creation accepts optional `knowledge` selection with `query`, `scope`
(`paths`, `tools`, `error`), `pin` and `mute`. These conditions remain on the Task
and are forwarded on every dispatch. The Context Pill supplies its current
query/Pin/Mute choices and explicit path/tool/error inputs. Knowledge search opens
in the stable+fresh default mode and offers an explicit inspection mode. The task
form offers immediate, batch and preempt dispatch. Eligible pitfall cards can match the Task goal or explicit
scope without treating a natural-language goal as one bounded FTS query; freshness,
ambiguity, mute and byte-budget exclusions still apply.

Only draft/queued/active/done/canceled are persisted. Recovery, confirmed unsent
restart intents, human questions, review, pause and pending countdown derive
one primary action in that priority order. Read-only dispatch is immediate;
batch/preemption intents have a five-second cancelable countdown. Uncertain sent
work is never automatically replayed. Answers and controls bind exact execution
identity; answers also bind request ID. Native command/file approvals are denied.
Every identity field is required at the HTTP and public Driver boundaries.
Optional trigger metadata is a bounded descriptor with `source` restricted to
manual/runbook/cron/hook and an optional `sourceId`; it creates no trigger engine.

Turn, wall-clock and automatic-continuation quotas stop further work. Budget
grants retain consumed work and record the human reason. Denied automatic
continuations do not consume a dispatch. Review explicitly accepts or requests
changes; revision changes requirements and can switch Runner. Old controls then
reject. A human can reopen completed read-only work with an explicit reason.

The three handoff columns separate substrate evidence, unverified Agent claims
and unresolved issues. Native Codex command completions record exact command,
exit code, collected/passing counts, source/dependency version, Node executable,
safe environment digest and identity. Node test verification requires positive
passing counts, zero failures, a read_only Workspace, and unchanged snapshots; other commands remain
observed. Facts lookup and Tier 2 context recheck these receipts. The safe
environment scope is stated and does not claim complete environment isolation.
Unavailable optional execution evidence remains unknown and does not block an
otherwise safe read-only dispatch. Empty observation inventories do not scan sources.
Dependency coverage inspects JavaScript syntax and lexical bindings, so comments,
strings, array literals and closed local helpers do not invent dependencies.
Actual ambient inputs, opaque loaders, escaped paths and uncovered package/module
resolution still prevent verification.

Failures retain source/environment/requirement scope.
Task exceptions persist fixed diagnostic categories and correlation IDs rather
than raw exception text, including superseded preparation and stop failures.
The same correlation identifies the ledger audit and task diagnostic.
Unchanged failed-basis repetitions and necessary rechecks are counted separately. Frozen-path hints and
read-only driver protection are distinguished. Idle turns release RunnerSlot;
retained native services remain separately visible. Reconciliation retires a
known live Session or confirms a Replay execution that owns no process. Lost
native ownership remains unknown and blocks replay pending the platform gate.

## Knowledge proposals, initialization and recovery

Scoped HTTP/MCP clients can flag observations and propose patches. Pitfall notes
retain appliesTo, trap/fix, evidence and invalidation context in L1; rejection
notes also enter L1. Agents cannot approve or directly write packs.

Shadow artifacts remain outside packs. Approval binds execution identity,
artifact/target digests, request ID and original physical pack identity. Under
the native Target lock, the orchestrator records a durable single-item intent
and complete original bytes/type/mode backup. The factory fsyncs temporary
bytes, preserves mode, rechecks the target and atomically replaces one file.
Effective intent/proposal finalization is one transaction.

Recovery distinguishes old/new/conflicting states. Index failures remain
not_effective and gate the target across projects sharing that physical pack.
Retry compares approval fields and execution identity independently of JSON
property order, and can rebuild indexing without replaying a completed write. Historical
factory batches and backups are preserved. New knowledge requires x_vane/L2;
L3 targets remain read-only. Knowledge keys are validated before proposal creation
and again before approved replacement, including recovered historical proposals.
Same-base different patches remain alternatives, and unapproved proposals never
  retire old cards. Concept identity includes both pack and normalized relative path;
  matching short names in different packs remain independent. Different versions of
  one logical concept or candidates declaring the same explicit override target
  remain inspectable alternatives. Independent complementary
pitfalls sharing applicability scope can be retrieved and injected together;
correctness is not inferred.

Initialization reports all options off. Management clients manually request a
pack in the selected project directory or a managed external directory, a
starter-card proposal, or AGENTS.md synchronization. Each uses the same Diff,
approval, Target-lock and recovery path. Existing manifests are preserved.
Managed instructions replace only one valid vane:start/vane:end block, preserve
surrounding bytes and reject malformed markers. Starter cards require a
kb_maintenance Task; Librarian Runs always start fresh Sessions. Their facts
remain declarations rather than execution proof.

Conflict previews show current external bytes and digest. A human can preserve
that exact edit, retain the backup and close the old intent, then create a
rebased Diff requiring new approval. Abandoned approvals cannot replay.
Two-file replacement, cross-pack batches and full platform ownership remain
outside these tickets' current single-file/read-only scope.

## Validation and limits

The approved seams are real daemon HTTP/WS/MCP clients, the shared workbench,
disposable files and recorded native protocol peers. The observation peer runs
real disposable Node tests rather than inventing exit codes or collection counts.
T07 retains 5,000 bilingual files, a real delta plus anchor relocation, and its
original 1,000 ms limit.

Before this continuation, the default suite passed 234 tests with two existing
skips and T07 at 741.718 ms. Its log is ../target/24-25-handoff-full.log.
Current final-suite and review evidence is recorded separately below.

The next independent review found additional native MCP, intent-crash recovery,
external-input, selector-scope, review-revision and quota/UI defects. These were
repaired and exercised through the approved public boundaries:

- Native Codex Tasks receive scoped MCP transport configuration and a stable
  Session token whose server-owned Run scope advances before dispatch. HTTP uses
  an environment bearer token; the stdio bridge receives scoped environment values.
  Tool calls carry project/Task/full execution identity; tokens stay out of prompts,
  argv and persisted records. Controlled child environment participates in receipts.
- Intent and proposal approval ID now commit atomically; startup repairs older
  intent-only records using their original durable approval. Physical legacy scopes
  also block writes when the old pack ID has changed.
- External filesystem or unsupported dependencies remain observed/unknown.
  Positive verification covers self-contained Node test/assert modules and covered
  local imports; source modules, dependency changes and excluded imports have real
  execution regressions.
- Path-glob, tool and error selectors use bounded source-snapshot evidence,
  captured before the index transaction. Scoped HTTP/MCP search supports these
  selectors; source mutations and additions invalidate their approved evidence.
- Review rejection increments requirementRevision, optionally records an L1 note,
  and queues an explicit revised dispatch. Quota grants retain an actionable pause;
  exhausted revised Tasks can obtain budget using a fresh confirmed-unsent identity.

These repairs passed focused runs in `target/25-input-intent-green.log`,
`target/24-25-review2-green.log`, `target/24-ui-budget-green.log` and
`target/24-funded-revision-green.log`. The subsequent default full suite is recorded
in `target/24-25-rereview-full.log`; the fresh Standards/Spec results follow at
handoff.

Earlier default and isolated native runs reproduced intermittent Codex
cleanup_timeout. A passing rerun does not explain that earlier failure.
Cleanup deadlines remain unchanged. macOS and opt-in live-Agent acceptance
limitations are retained; no T02/H4b human decision or ticket closure is inferred.

The second review-repair full run passed all daemon checks and T07 (**882.150 ms**),
but reported **255 passed, six gateway cleanup_inspection_failed failures and two
skips** (`target/24-25-rereview-full.log`). The two affected unchanged gateway suites
then passed **39/39** in `target/24-25-gateway-recovery.log`. This recovery does not
establish the original failure's cause. The final unchanged default retry, including
the ambient external-input regression, is captured in `target/24-25-final-full.log`.

## Earlier repair validation

The latest review repair pass binds literal command test paths to the execution
directory, includes dependency/generated files in the bounded source snapshot,
and hashes the complete daemon environment without retaining its values. Bare,
dynamic or unsupported imports, out-of-directory test files and NODE_OPTIONS
leave command verification unknown. Default facts exclude stale/unknown receipts;
inspect retains history. Handoff display and the next Run regrade applicability.

Task attempts persist start/deadline before Session startup and settle elapsed
time once on terminal, exception, finalization or restart. Expired startup cannot
dispatch a turn. Runs persist the original driver type, so interrupted Replay can
reconcile after restart even when the Runner changes; lost native ownership stays
blocked. Late events are checked against the current Task dispatch identity.

Approval rechecks abandoned recovery after acquiring Target and rejects preserved
legacy scopes under the same lock. Approved dependency evidence includes both
request and content applicability. The shared workbench uses read-only CodeMirror
MergeView and generation-guarded loaders; real delayed responses cannot replace
the newly selected project's tasks or proposals.

Focused public regressions passed in `target/24-25-repair-targeted.log`,
`target/25-final-targeted.log` and `target/25-project-switch-green.log`.
Before the additional review repairs above, the default full-suite repair run passed **251 tests**, with **two existing
skips**, in `target/24-25-review-fixes-full.log` (259.40 seconds). T07 measured
**892.708 ms** against the unchanged 1,000 ms limit. Final review results follow
below.

Before these review repairs, the default `pnpm test` run passed **244 tests**, with **two existing skips**
([full log](../target/24-25-complete-full.log)). T07 measured **614.726 ms** against
the unchanged 1,000 ms limit. Build, lint and `git diff --check` passed. The earlier
242-pass run had one obsolete R06-placeholder assertion, which was updated for
the implemented execution grading; its original log remains preserved.

Independent Standards and Spec review results are recorded at handoff. No commit,
push, issue closure, platform gate or human-stage decision is implied.

## Third review repairs and evidence

The next independent review identified two Spec findings and two Standards
breaches. Both axes found that revising requirements or switching Runner saved a
draft with no workbench dispatch action. The evidence findings covered executable
TypeScript targets/helpers and a directory package entry that loaded an external
module. Public regressions reproduced all three input escapes as false
`verified/fresh` receipts (`target/24-25-review3-red.log`). The corrected shared
workbench regression reproduced the missing dispatch button
(`target/24-ui-revise-red.log`).

Execution verification now accepts only JavaScript test targets inspected by the
snapshot. Relative imports require an exact regular JavaScript module or JSON
data file. TypeScript/native loaders, implicit extensions and directory package
entries remain unknown. This intentionally does not claim complete module-loader
coverage. All three new input regressions passed in
`target/24-evidence3-green.log`, including checks after the external input changed.

Requirement revision now queues the task for explicit dispatch after clearing the
old identity. The shared browser regression switches to a second Replay Runner,
dispatches through the workbench, and verifies the new Run and requirement
revision. Four control/recovery tests passed in
`target/24-25-review3-control-green.log`; they include this workbench sequence,
quota/review control, unavailable optional execution evidence and recovery of an
intent-only approval crash window. Build passed in
`target/24-25-review3-build.log`; lint and `git diff --check` passed in
`target/24-25-review3-lint.log` and `target/24-25-review3-diff-check.log`.

The preceding default retry completed with **253 passed, nine failed and two
skipped**, with T07 **890.523 ms** (`target/24-25-final-full.log`). Seven failures
were gateway `cleanup_inspection_failed`; two were daemon startup
`DAEMON_UNAVAILABLE`. Those two startup scenarios passed the focused recovery
above. Neither the focused recovery nor the earlier gateway 39/39 recovery
explains the full-run failures.

The repaired-tree default run is captured in `target/24-25-review3-full.log`,
with unchanged concurrency, cleanup deadlines and T07 workload/assertions.
Fresh fourth-round Standards and Spec delegates initially failed to start due
to provider HTTP 429 and produced no review result. Their retry results and the
completed default-run outcome are recorded below when available.

The same-model T3 retry also failed before reviewing with HTTP 429. The user then
explicitly approved native review agents with the same model; fresh Standards and
Spec reviewers were started against the complete local tree. No review pass is
inferred from the failed provider attempts.

## Repaired-tree default-suite outcome

`target/24-25-review3-full.log` completed with **260 passed, five failed and two
existing skips** in **366.36 seconds**. All daemon acceptance tests passed.
T07 measured **516.159 ms** for the unchanged 5,000-file workload and 1,000 ms
threshold. This is not a green default-suite result.

Four failures were gateway `cleanup_inspection_failed` and one was
`cleanup_timeout`, in `stdio-driver.test.ts` and `native-contract.test.ts`.
The two failed daemon-startup scenarios from the preceding run recovered in this
default run. The gateway files are rerun without changing test settings in
`target/24-25-review3-gateway-recovery.log`. Recovery does not establish the cause
of the default concurrent cleanup failures.

The unchanged gateway rerun passed **39/39** in **74.39 seconds**
(`target/24-25-review3-gateway-recovery.log`). The default suite remains recorded
as failed. Final implementation-note whitespace verification also passed in
`target/24-25-handoff-diff-check.log`.

## Computed loader review repair

The fresh native Spec review found one P1: computed CommonJS loading could read
external files while retaining false verified/fresh receipts. The parent also
reproduced computed ambient access. Both real commands exited zero with one
passing assertion, and both incorrectly verified before the repair
(`target/24-computed-loader-red.log`, `target/24-computed-ambient-red.log`).

The conservative source gate now rejects computed access and escaped names,
non-exports access to `module`, and ambient global references. It retains the
exact inspected JavaScript/JSON import gate; unsupported source remains unknown.
All eleven input-coverage cases and the positive source/assertion/invalidation
regression passed: **12 tests** in `target/24-closed-coverage-green.log`.
The three earlier unsupported-loader cases additionally assert real command
success and a passing assertion (`target/24-evidence3-execution-green.log`).

Build and lint passed in `target/24-25-closed-build.log` and
`target/24-25-closed-lint.log`. The final production-tree default rerun is captured
in `target/24-25-closed-full.log`; original test settings remain unchanged.

That default run passed **267 tests, with two existing skips**, in **286.31
seconds**. T07 was **537.073 ms**. It establishes a green run after the computed
loader repair; it predates the following snapshot repair.

## Closed node:test API review repair

Standards found one P1: a `node:test` context can compare a file snapshot outside
the captured root. The real-daemon regression reproduced a successful command,
one passing assertion and false verified/fresh grading
(`target/24-file-snapshot-red.log`).

The source gate now uses the already locked Acorn parser to check test API use
structurally. It accepts direct `node:test` registrations and simple const
aliases used only for registration calls, with literal callbacks taking no
TestContext arguments. Opaque test contexts, namespace methods and escaping
aliases remain unknown. `arguments` access also remains unknown. This is a
deliberately conservative supported subset; it does not claim general JavaScript
or test-runner dependency coverage. Cheap source gates run before parsing, and
once coverage is unknown the remaining files still contribute their digests.

All twelve input-coverage cases and the meaningful positive source/zero-assertion/
invalidation case passed: **13/13** in `target/24-node-test-closed-green.log`.
Build and lint passed in `target/24-node-test-closed-build.log` and
`target/24-node-test-closed-lint.log`. Current-tree default validation is captured
in `target/24-node-test-closed-full.log`. Fresh native Standards and Spec reviewers
independently assess this final repair and the complete local diff.

That default run passed **268 tests, with two existing skips**, in **368.94
seconds**. T07 measured **784.237 ms**. It predates the following package-scope
repair.

## Package metadata review repair

The next Spec report found that an ancestor `package.json` outside the captured
directory could control `.js` module type while leaving receipts falsely fresh.
The real-daemon reproduction exited zero with one passing assertion and false
verified/fresh grading (`target/24-package-scope-red.log`).

For `.js` inputs, source coverage now requires a controlling package manifest
within the captured directory. That manifest already participates in the complete
source digest. An external controlling manifest leaves coverage unknown rather
than extending the snapshot beyond its declared root. Both public regressions
passed (`target/24-package-scope-green.log`): external metadata remains unknown
before/after change, while in-root metadata verifies and becomes stale after its
module type changes. Build and lint passed in `target/24-package-scope-build.log`
and `target/24-package-scope-lint.log`.

The package-scope default run passed **270 tests, with two existing skips**, in
**387.30 seconds** (`target/24-25-final-scope-full.log`). T07 measured
**772.772 ms**. This run predates the following command-target repair.

## Directory command-target review repair

The next Standards review found that a command path ending in `.cjs` could be a
directory. Node discovers its `.cts` tests, which the JavaScript source gate
does not inspect. The real-daemon regression executed an external-file read with
exit code zero and one passing test, but the receipt was incorrectly marked
verified/fresh (`target/24-directory-target-red.log`).

Every eligible command target now resolves to an in-root regular JavaScript
file. Bracket, brace and extglob syntax is rejected alongside the existing
command metacharacters, so directory discovery and unsupported patterns remain
observed/unknown. The full public execution-coverage matrix passed **15/15**
(`target/24-directory-target-green.log`), including unknown coverage before and
after changing the external file. Build and lint passed in
`target/24-directory-target-build.log` and `target/24-directory-target-lint.log`.
Tracked whitespace validation passed in `target/24-directory-target-diff-check.log`.

## Earlier full-tree validation and review

The final unchanged default `pnpm test` passed **271 tests, with two existing
skips**, in **398.87 seconds**, with exit code zero
(`target/24-25-directory-final-full.log`). T07 measured **781.313 ms** for the
unchanged 5,000-file workload and 1,000 ms threshold. Default concurrency,
cleanup deadlines and performance assertions remain unchanged.

The separate native Spec review found **zero confirmed remaining findings**
(P0/P1/P2/P3: 0/0/0/0) after freshly rechecking the directory repair and the
complete working tree. Its report is
`target/spec-final-fresh-20261228-report.txt`.

The separate final Standards review found **zero documented breaches** and
**one possible P3 Duplicated Code smell**: identical public-HTTP polling helpers
in `apps/daemon/src/acceptance.test.ts` at lines 383 and 420. This is a maintenance
judgement, with no failed behavior or acceptance blocker inferred. Its complete
report is `target/standards-directory-final/review.md`. Both independent reviews
covered all 32 tracked changes and 10 complete new files, and rechecked the final
directory repair. Completed reviewers are closed.

Earlier intermittent Windows cleanup failures remain unexplained by these
passing runs. Changes remain local and uncommitted; no issue closure or later
platform/human acceptance is inferred.

## Polling-helper cleanup and re-review

Task acceptance scenarios now share `waitForTask`, which performs the
same public HTTP reads with the original 100-attempt bound and 20 ms interval,
then returns the observed Task when the scenario's predicate matches. Each
scenario retains its distinct predicate and assertions, and assigns returned
Tasks when later checks need current identity, quota or repeat metrics.
The duplicated loops and their captured Task mutation are removed. This includes
the additional review-state loops found in the first fresh Standards review.

The two affected real-daemon scenarios passed **2/2** in **9.28 seconds**
(`target/24-25-polling-helper-tests.log`). Build, lint and tracked whitespace
checks passed in `target/24-25-polling-helper-build.log`,
`target/24-25-polling-helper-lint.log` and
`target/24-25-polling-helper-diff-check.log`. The preceding 271-test default run
predates this test-helper refactor; no new full-suite run is claimed here.
Fresh Standards and Spec reviews reassess the complete working diff and new
files against the same fixed point.

After consolidating the remaining loops, all **nine affected real-daemon
scenarios passed** in **44.91 seconds**
(`target/24-25-polling-helper-final-tests.log`). Final build, lint and whitespace
checks are recorded in `target/24-25-polling-helper-final-build.log`,
`target/24-25-polling-helper-final-lint.log` and
`target/24-25-polling-helper-final-diff-check.log`. The additional remaining
polling finding was included in the fresh final Standards recheck.

Final independent review outcomes for all 32 tracked changes and 10 complete new
files: **Standards: zero documented breaches and zero remaining heuristic
smells; Spec: zero confirmed findings**. Both axes report P0/P1/P2/P3 counts of
0/0/0/0. The reports are `target/polling-helper-review/standards-final.md` and
`target/polling-helper-review/spec-final.md`. Both earlier polling findings and
the final `ManagedTask` annotation were rechecked. Completed reviewers are
closed. The helper refactor remains local and uncommitted; the earlier default
full-suite result is preserved without claiming a new full run.

## Full-suite validation before commit

The subsequent unchanged default `pnpm test` passed **271 tests, with two existing
skips**, in **378.22 seconds**, with exit code zero
(`target/24-25-precommit-full.log`). T07 measured **513.418 ms** for the unchanged
5,000-file workload and 1,000 ms threshold. The build passed in
`target/24-25-precommit-build.log`; whitespace validation is recorded in
`target/24-25-precommit-diff-check.log`. All 42 reviewed file hashes remained
unchanged throughout the test run before this validation note was appended.
This run includes the final polling-helper refactor. Both independent review
reports remain at zero findings. Earlier intermittent Windows cleanup failures
remain unexplained by passing reruns; later platform and human gates remain
outside this acceptance. The user authorized committing these reviewed changes.
