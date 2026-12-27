# P1R-01 / issue #18 — implementation checkpoint

Parent: spec #17. Date: 2026-12-27.
Source base: `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`.
This report accompanies the implementation commit; the base alone does not identify it.
Implementation is ready for Standards/Spec review. Cross-platform acceptance remains open.

## Completed behavior

- Import `x_vane` and legacy `x_console` without rewriting original source or unknown
  metadata. Combine equivalent/non-overlapping fields; shared-field conflicts are
  warned, disable default inline eligibility, and keep indexed freshness unknown.
- Parse new exact/trimmed anchor hashes, feature-line hints, `applies_to`, and explicit
  `overrides`. Keep legacy exact-hash compatibility and the 4096 UTF-8 byte budget.
- Separate producer-declared trust from lifecycle. Reviews before the last declared
  generation do not contribute current trust; this advisory metadata is not Vane
  execution verification or write authorization.
- Use NFC logical concept keys with original case-sensitive protocol IDs and paths.
  Reject ambiguous snapshots without replacing the previous index. Cache schema 4
  rebuilds derived metadata and retains existing write-batch/scope records.
- Reject duplicate pack identities, unknown directory/file links and hard-linked
  Markdown aliases. Keep the index cache physically outside project/source roots.
- Discover clean, dirty and non-Git projects without initialization or script execution.
  The dirty fixture includes staged/unstaged/untracked files and compares every file
  and the real Git index before/after external indexing. Clean discovery also compares
  the full Git directory; non-Git intake compares all original bytes.
- Return immutable declared scripts, explicit package-manager and known configuration
  paths, with source hashes, dependency hashes and digest. Lockfile/config changes
  change the digest; no arbitrary test filtering arguments are inferred.
- Explicit new documents reject legacy extension writes and accept caller-supplied
  `x_vane` documents. Imported legacy Markdown remains byte-identical. Production
  approval/recovery semantics remain assigned to the later proposal ticket.

## Verification

Public seams: `parseOkfDocument`, `parseOkfBundle`, `discoverProject`,
`directoryKnowledgeSource`, `openKnowledgeIndex`, and its existing explicit batch API.
Tests use real filesystem/Git/SQLite fixtures, without private SQL assertions.

Windows results on 2026-12-27:

| Check | Result | Exit |
| --- | --- | --- |
| knowledge-factory tests | 60 passed / 8 files | 0 |
| repository typecheck and build | passed | 0 |
| repository lint | passed | 0 |
| full default repository suite | 159 passed, 1 failed, 1 live skip | 1 |
| pre-existing changed files | all 35 byte-identical | 0 |
| implementation whitespace diff | passed | 0 |

The full-suite failure is the existing gateway malformed-JSON supervisor cleanup
path (`cleanup_inspection_failed`), outside #18's changed code. This is not a green
repository acceptance result. T07 measured 894.985 ms in the package run and
942.522 ms in the full run against the unchanged 1000 ms threshold.

Full logs and red/green slices are retained under ignored `target/p1r18/`, including
`21-package.log`, `22-types-build.log`, `23-lint.log`, and `24-repository.log`.
The pre-existing 35 files have byte-identical backups and SHA-256 records in
`baseline.json` and `baseline-files/`. They are included in the commit at user request.

Reproduce from the repository root:

```powershell
pnpm --filter @vane/knowledge-factory test
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
```

macOS has not been exercised. No final Windows/macOS stage acceptance, complete
spec #17 delivery, or approval of a later production write path is claimed.

The complete staged diff has three pre-existing extra EOF blank lines in preserved
research documents; those bytes are retained at user request (staged diff check exit 2).

## Review correction checkpoint

See `P1R-01-review.md` for separate Standards and Spec reports. Five distinct confirmed
findings have public regressions and fixes: observed-source review invalidation,
NFC-equivalent rename refresh, replacement resolution, equivalent anchor aliases,
and consistent graph keys. Post-correction package validation passes 66 tests.
Typecheck/lint/build pass. The default repository rerun passed 166 tests with one
existing live skip (T07 946.768 ms); the initial failure above remains retained.
Schema 4 preserves derived producer-review observations during metadata rebuilds;
these are not durable execution or approval records.

Final review-fix code validation also passed 166 tests / one live skip (exit 0),
with T07 975.522 ms. Static/build checks passed. Logs: `43-final-repository.log`,`44-final-types.log`, `45-final-lint.log`, `46-final-build.log`.
