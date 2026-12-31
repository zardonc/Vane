# Actual platform CI repair

Repair base: `a1c62e17978e771f6d649184a6e1820d163454863860e1125636bb8a6e0f2fe5`.
The ignored `target/ci-platform-repair/receipt.json` records the final commit,
source manifest, tools, effective Cargo directories, commands, exit codes,
selected assertion counts, and hashes of the preserved original evidence.
This worktree does not push, query PR checks, or close #32/#17/#26/#33.

## Original executed failures

Run `52900577898` reached the correct immutable source on both platforms.
The primary checkout retains the complete Windows and macOS artifacts at
`target/phase1a-continuation/ci-run-52900577898{,-macos}` and the corresponding
job logs. Those original files are read and hashed, never overwritten.

Windows job `163774109218`: native build/clippy/fmt succeeded; native tests
exited 101. The four unit checkpoints could not find Node. All pnpm checks
and `git diff --check` exited 1 immediately with missing-program messages.
The collector copied `process.env`, read only `environment.PATH`, and added
`PATH` alongside the inherited `Path`. The new value lost inherited tools
and took precedence when Node serialized the Windows child environment.

macOS job `163774108936`: native runtime tests had 8 passes and 12 failures;
the default suite collected 498 assertions, with 363 passes, 67 failures,
and 68 pending. The 67 failures span: public evidence (1), daemon acceptance
(28), replacement index (1), protocol probe (3), native platform adapter (7),
workspace downgrade (5), and workspace service (22). Every original failed
assertion and full failure message is retained in `macos-failures.json` in
the ignored repair directory; no failures or pending cases are waived.

## Repairs and behavioral boundaries

- Collector: preserve the first inherited case-insensitive PATH spelling in
  Node's lexical order, remove duplicate spellings, and prepend the resolved
  Cargo directory. POSIX PATH remains case sensitive; missing paths do not
  discover ambient tools. The collector executes its six lightweight support
  regressions before the unchanged native/default matrix. Summary and failure
  gates retain nonzero exits, missing programs, failed reports and zero collection.
- Native macOS: `PROC_PIDTBSDINFO` uses argument 1 to include unreaped zombies.
  The previous argument 0 returned ESRCH for a zombie while `kill(pid, 0)`
  still found its PID, producing `io_error`/osCode 3 during physical stop.
  The existing status-5 check now receives the actual birth identity and still
  rejects PID reuse, wrong births/boots and unknown queries. A macOS-only test
  uses `/bin/cat` EOF as an exit barrier, checks the unreaped birth identity,
  confirms execution exit, and refuses a stale birth. It has been cross-compiled,
  not executed on this Windows host.
- Path fixtures: temporary roots are realpathed before manually inserting
  projects/tasks into the ledger or supplying pack bindings. `/var` versus
  `/private/var` previously created distinct seeded/registered project IDs,
  turning valid knowledge requests into INVALID_REQUEST and making a purported
  Worker credential invalid; the request then used the test helper's management
  default. This explains the misleading 201/403 and 400/201 expectations.
  Replacement-index callbacks likewise used a noncanonical pack root that could
  not match the registered mount. Workspace fixtures used the `/var` symlink
  ancestor and were refused before their intended downgrade/preparation case.
  The production symlink/reparse, scope and CAS rules are unchanged. New
  regressions verify project alias reopening preserves its physical ID and
  workspace registration refuses a link while accepting the canonical identity.
- POSIX protocol probe: reuse the existing stdio supervisor in its own detached
  process group. It stays alive after provider exit, so cleanup has a live owned
  anchor and can stop descendants without signaling the caller or an unrelated
  group. Unexpected supervisor loss refuses cleanup rather than signaling a
  recycled provider PID. Existing probe framing, correlation, limits and error
  contracts remain; the new regression also checks an unrelated live process.

Official implementation references: Node's
[child-process environment rules](https://github.com/nodejs/node/blob/main/doc/api/child_process.md),
Apple's [proc_bsdinfo/PROC_PIDTBSDINFO definitions](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/proc_info.h),
[proc_pidinfo findzomb handling](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/proc_info.c),
and [libproc wrapper](https://github.com/apple-oss-distributions/xnu/blob/main/libsyscall/wrappers/libproc/libproc.c).
Fetched Apple source excerpts and their hashes are in the ignored receipt.

## Verification and limits

The collector's old PATH formula reproduces 2 failures out of 6 cases; the
corrected environment passes all 6. This includes a real child process and
preservation of Node/Git/pnpm/PowerShell path entries, both Path/PATH spellings,
duplicates, Cargo precedence, and fail-closed evidence gates.

Targeted Windows daemon authorization/initialization/startup checks pass 3
selected assertions (89 filtered). The two previously failed Driver cleanup
assertions pass (38 filtered). An earlier 40-case Driver attempt within the
restricted sandbox failed 38 checks because CIM was unavailable; it is retained
as blocked environment evidence and does not establish a product regression.
The parent also retains #33's original 508-case run (503 passed, 3 failed,
2 skipped). The intermittent cleanup/startup failures from that run are not
claimed fixed by these successful selected reruns. The final integrated default
run must resolve them or preserve their safe diagnostic cause. The two affected
Driver test paths now retain cleanup's existing safe cause metadata through
`captureCleanup`; this is evidence capture, not a claimed timeout repair.

Initial path/index selection passes 29 assertions; the final selection including
the new registration/alias tests passes 32. All 17 Windows
protocol probe assertions pass. The final daemon selection explicitly names the
28 failed macOS acceptance cases and the parent's Windows startup failure;
it passes 27 with 2 UI failures and 63 filtered. Those two failures came from
the absent workbench bundle in this fresh checkout. After the required bundle
was built, both UI cases pass (90 filtered); the original failed report is kept.
This combined selected evidence is not a fresh 29-case all-pass report.
Pinned Windows native compilation and Rust formatting pass, and all four native
unit checkpoints pass under the repaired collector environment. The already
installed `aarch64-apple-darwin` target compiles all native test code successfully.
Compilation proves neither macOS runtime nor stop/service behavior.

No full default suite is repeated in this worktree. Parent integration combines
the independent #33 measurement repair and this patch before the next changed-
source default run and actual Windows/macOS CI execution. Cleanup remains at
5 seconds and Windows inventory at 2.5 seconds. Original failed/pending native
and default platform results remain failed/pending until those real runs pass.
Clean VM, authenticated real Agent and human T02/H4b remain unverified and are
scheduled after automation; ACP code writes remain disabled and cooperative
protection is not an OS sandbox. No shared Cargo cache or global data is deleted.
