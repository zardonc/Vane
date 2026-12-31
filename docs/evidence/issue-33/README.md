# #33 T02/H4b engineering and human acceptance kit

Engineering follows the development-first authorization in
[`phase-1a-development-and-validation.md`](../../plans/phase-1a-development-and-validation.md),
ADR-0003, live #33/#26/#17 and the authoritative Agent-console T02/H4b criteria.
**#26/#33/#17 remain OPEN; T02/H4b and later Phase1A release are pending.**
The starting integration is `a3fcea177df7cee655ad7efc77fd0122c214777b80b96d2fe9d509c865b00ee9`.
Each final receipt binds the tested files, commit, native binary, configuration,
tools, commands/exits and actual collected/pass/fail/skip counts.

## Reproduce engineering

Follow the primary `LOCAL-DEV-ENV.md`, pinned toolchains and frozen lockfile.
Use a unique Cargo final namespace under the documented public cache; keep
intermediate caches, existing artifacts and global configuration intact.
Compile separately from timed runtime. The collector builds the native binary
and copies it to the existing test location before the public workflows.

```text
pnpm install --frozen-lockfile
node scripts/collect-phase1a-value-evidence.mjs
```

The collector runs the existing native build/tests/Clippy/format and standard
build/typecheck/lint/UI bundle/default `pnpm test` once. Windows native tests
remain serial; default Vitest worker settings remain unchanged. New aggregate
pilot cases allow 180 s for three complete workloads; **native physical stop
and cleanup remain 5 s and inventory remains 2.5 s**. Zero collection, failing
commands, missing records and failed assertions cannot pass the receipt.
After committing the unchanged tested files:

```text
node scripts/collect-phase1a-value-evidence.mjs --seal
```

The seal refuses changed source/measurement files and writes
`target/issue-33/receipt.json` and `handoff-manifest.json`. Full logs and actual
records remain ignored. Historical #32 counts are never added to this run.

After compilation, individual smoke/pilot commands are available:

```text
node --import tsx scripts/measure-phase1a.ts h4b serial
node --import tsx scripts/measure-phase1a.ts h4b copies-2
node --import tsx scripts/measure-phase1a.ts h4b copies-3
node --import tsx scripts/measure-phase1a.ts t02 0 cold
node --import tsx scripts/measure-phase1a.ts t02 1 warm
```

H4b provisions the **same three tasks and deterministic baseline** in every
condition. Serial executes one fresh task copy at a time; dual executes waves
of two then one; triple prepares three and verifies the third is pending while
two owned providers/descendants meet the #32-style TCP barrier. All three modes
retain their three historical copies and exports, so retained disk bytes do
not represent one-copy disk reclamation. The runner cap stays two. Each task
uses the public workbench client, separate daemon, SQLite, real Git/FS, native
ownership/physical stop, immutable freeze, candidate verification and approved
branch/export. Fixture command approval is scoped like #32; it is not real
authenticated Agent or human quality acceptance.

Actual monotonic phase intervals cover preparation, dispatch, barrier waiting,
execution/physical stop, freeze, verify, export, instrumentation and daemon
cleanup. Overlapping task intervals are not summed as elapsed; the whole
workload has its own stopwatch. Barrier holds and observer overhead are visible,
never invented model costs. Successes, recovery steps and retained logical file
bytes are recorded. Workspace recycling remains pending under the seven-day
mark/explicit approval/identity/physical-stop checks; no global cache purge.

T02 is an **input-route Replay smoke**, with three tasks per condition in
separate projects/apps/knowledge stores: original omits prepared materials,
manual-same places the same materials in the goal, Vane mounts the same frozen
knowledge and uses real context retrieval/Task continuation machinery. All
three use the control-plane client and Replay, so this is not a measurement
of the real original CLI or incremental model value. Quality, omissions,
exploration/retries, first-pass, vendor input/cache and all human costs stay
null. Six permutations balance condition position/carryover across six blocks;
incomplete cycles and task familiarity must be recorded. Ten groups are pilot
only. Warm means a context warmup in a fresh app, never OS/vendor cache cold.

## Human package and stopwatch

```text
node --import tsx scripts/measure-phase1a.ts kit-init target/issue-33/human-kit
node --import tsx scripts/measure-phase1a.ts kit-check target/issue-33/human-kit
```

This creates reviewable `experiment.json`, `version.json`, `T02.json`,
`H4b.json`, `decision.json` and a pending validation report. Existing records
cannot be overwritten. Checked-in templates and `decision.schema.json` define
the input contract; missing thresholds are required pending fields, not zero.

1. Fix the real task set and baseline, immutable knowledge/facts/pitfalls,
   CLI/model/configuration, quality reviewer/criterion, platform and familiarity.
   Hash exact bytes and fill the binding in `experiment.json`. Record allowed
   overhead and continue/trim criteria **with the user's pretrial provenance**.
   Set planned block counts and cold/warm order before observing outcomes.
2. Run `kit-freeze target/issue-33/human-kit`. It refuses pending fields and seals
   exact experiment bytes/time. Preserve that file throughout trials. No real
   authenticated Agent is launched by this command.
3. Run the selected real original CLI, manual-same-materials CLI and Vane
   retrieval/continuation on equivalent tasks using separate trial stores. Use
   the same snapshot/configuration and fixed quality test. Rotate all six
   condition orders; alternate cold/warm order, record prior familiarity and
   visible cache scope. Application/fixture cold does not imply OS cache cold.
4. Start a wall stopwatch before preparation. For every action record start/end,
   actor and evidence: organization, dispatch, waiting, execution, approval,
   recovery, freeze, verification, export, manual integration and cleanup.
   Pause active human timers during unattended waits; retain wall intervals.
   Record success/attempt counts, each recovery action, omitted constraints,
   exploration/retries and first-pass quality independently. Unobserved values
   remain null. If vendor cache is visible, aggregate per-request cached/input
   once; do not re-add cumulative usage.
5. Repeat H4b serial/dual/triple on the same workload/quality/baseline/config.
   Keep two-running admission, record the third's actual wait, native ownership
   and physical-stop evidence. Export/freeze digests and manually integrate only
   into an explicitly selected trial target. Record disk before/after retention
   and cleanup; preserve failed artifacts and uncertainty.
6. Copy `measurement.template.json` for each real record; use
   `track=real-authenticated`, actual phase/human intervals and evidence paths.
   Put records under `T02.json.records` (original/manual-same/vane) and
   `H4b.json.records` (serial/copies-2/copies-3), with matching summary bindings.
   Review quality and costs by the preconfirmed criteria. Fill exact summary
   hashes, recorded times, user decision actor/time/source and risk disposition
   in `decision.json`; then run `kit-check`. It loads actual referenced bytes,
   derives completeness, checks versions/digests and experiment chronology.
   Missing/changed/Replay evidence keeps the decision pending. This validator
   does not execute issue closure or infer the user's choice.

## Process metrics and limits

The [repair record](repair.md) preserves the failed pre-repair full collection
and distinguishes the tested identity regression from pending heavy validation.
Peer retirement binds every execution revision field plus native PID/birth;
later waves cannot inherit an earlier PID's retired state or cached birth.

`measure-owned-processes.ps1` makes fresh PID/parent-PID-filtered CIM queries,
never a systemwide unrelated inventory. Snapshots bind PID plus birth, exclude
external Agent subtrees from Vane's daemon/native tree, reject overlap/reuse
and retain missing/permission-failed metrics as unknown. Windows private commit
bytes and resident working-set bytes are separate; resident shared pages can
appear in multiple processes. CPU is lifetime kernel+user per identity: **do
not sum repeated snapshots**. Report sample count and observed snapshot peaks;
short-lived processes between samples leave full-lifetime accounting unknown.

Desktop is absent. In tests, the embedded workbench client shares the test
process and is excluded from daemon accounting. The standalone H4b command
includes its dedicated controller root and excludes the sampling observer.
A real desktop/workbench deployment must supply its own birth-bound roots.
For a fresh real snapshot, redirect the `sample` command to an ignored JSON file:

```text
node --import tsx scripts/measure-phase1a.ts sample APP_PID,DAEMON_PID AGENT_PID
```

Record the actual numeric roots, births and roles; this is observation only,
never a stop/lease/admission or full-lifetime certificate.
Known native/CLI/proxy descendants observed under the daemon are included;
unobserved descendants are not zero. macOS runtime/metric semantics, clean VM,
real model and authenticated Agent are unverified. Snapshot absence/path checks
do not prove that all historical unknown descendants stopped. Current owned
stop evidence applies only to its recorded execution identities.

## Later Phase1A scope and risks

The decision package may propose retaining the current clean dual-copy scope
or trimming compilation/organization/approval burden according to actual
T02/H4b costs. No detailed downstream tickets are opened. Later desktop/WIP/
main-directory apply/external leases/Electron distribution remain deferred,
along with the #32 deferred matrix. Recheck OS/platform admission, model/API
changes, cleanup ownership, quality and human burden before any future expansion.
Cooperative protection is not an OS sandbox; ACP code writes remain disabled.

Archive receipts, logs and immutable export/measurement files by digest before
any authorized cleanup. Failed attempts remain separate evidence. Live data
directories contain ephemeral management credentials and are not publishable
evidence; do not copy databases/WAL, mutable copies, complete Git stores or
native caches into a public archive. No worktree deletion is authorized here.
