# PR #16 Windows CIM cleanup repair

Date: 2026-12-29. Repair base: `7707cac98c36fcf1a7c10acb0637b60549d59b63377a6686d6382e2351f09b1d`.

## Problem and repair

An owned Windows PID can return EPERM during exit verification. The fallback
inventory previously accepted `[]` even when `Get-CimInstance` had emitted a
nonterminating error: PowerShell could exit successfully after converting the
failed query's empty output to JSON. Cleanup could then resolve without evidence
that the inaccessible process had exited. This conflicted with #24's separation
between requesting stop and confirming stop, and its requirement to preserve
unknown resource occupancy.

Both initial process-tree inventory and fallback PID inventory now set
`$ErrorActionPreference = "Stop"` and reject nonempty stderr. Query failures map to
the existing safe `cleanup_inspection_failed` error. The original stop deadline,
owned-process termination, and uncertain-stop behavior remain in effect.

## Regression evidence

`packages/agent-gateway/tests/windows-inventory.test.ts` exercises both real
inventory methods. Its query-error cases substitute a nonexistent CIM class in
the actual PowerShell command, without changing WMI or system services. Separate
cases cover error output accompanying successful empty JSON, successful empty
output without errors, and live-process inventory.

The close-path cases start a real owned stdio supervisor, terminate it using the
normal Windows cleanup path, inject EPERM for the owned PID probe, and require
the fallback inventory failure to reject cleanup. They confirm that the test's
owned supervisor has exited after restoring the probe. This establishes the
failure boundary without claiming an actual WMI outage or surviving process was
observed during ordinary tests.

Before the production fix, the seven-test regression reported six failures and
one pass. After repair and adding the successful-empty-output control, all eight
tests passed. The prior review's two isolated reproduction assertions also both
passed against the repaired source. The previously confirmed root cause was
reused; the repair was checked through the original and real-process regression
paths.

## Validation

Logs are retained under ignored `target/pr-16-cim-fix`.

- New inventory/close regressions: 8/8 passed (`windows-inventory-green.log`);
  failing baseline preserved in `windows-inventory-red.log`.
- Original reproduction: 2/2 passed (`original-repro-green.log`).
- Complete native tests with default concurrency: three runs each 35/35 passed
  (`native-default-1.log` through `native-default-3.log`).
- Serial native control: 35/35 passed (`native-serial-1.log`). The prior native
  service-publication EOF and stop failures did not recur in these four runs.
- Windows all-target Clippy with warnings denied and Rust format check: passed
  (`clippy-1.log`, `fmt.log`).
- TypeScript build and lint: passed (`build.log`, `lint.log`).
- UI production bundle: passed as the first stage of `pnpm test`.
- Full `pnpm test`: 366 passed, 2 skipped; 33 files passed and one skipped, exit
  code 0 in 549.09 seconds (`vitest-full.log`). T07 was 666.508 ms with the
  unchanged 5,000-document workload and 1,000 ms threshold.
- Source/test hashes are captured in `source-manifest.json` and checked again
  before committing. Whitespace validation uses `git diff --check`.

## Remaining gates

Independent review of this repair is deferred. No new subagents were started for
the repair; the outstanding earlier review was canceled. Real macOS execution,
human #26 T02 acceptance, power-loss durability, and complete #17 acceptance
remain unverified. Production code_write, R11 and R14 remain disabled. Local
validation is not hosted CI acceptance; hosted PR checks were absent when read.
