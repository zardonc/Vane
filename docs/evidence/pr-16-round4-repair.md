# PR #16 round-four native and Spec repair evidence

Date: 2026-12-29. Previous published head: `9012ecb17fc8d6e38d7b2f9fada2ac856d7feb5a0d247d151aef71556cf1b9ea`.
Original review point: `8820a493`, relative to `main` at `3c577992062ebeb7fced61cc3046ba407d8aef60b27efbbe58029b853f276985`.

Native repair: `410704a46201f6e3ce9b9fc1b35224affb15832a5fc902254d3023f7ae97c56e`.
Final code/test commit: `fbcefa94038a844c9fffcd03e8f1815e90634587fbd4d8ffd9597988bccc7d94`.
The subsequent publication commit adds only this evidence document. The preceding user documentation and route/fixture commits are preserved.

## Native intermittency: reproduced and localized

Before the native repair, three default-concurrency runtime runs failed: 19 passed/1 failed, 17 passed/3 failed, and 19 passed/1 failed (`baseline-runtime-1.log` through `baseline-runtime-3.log`). Stop errors reported `already_exists`, OS code 80, and `writerStopped:false`.

Temporary tagged diagnostics captured OS code 5 at scratch creation and replacement, followed by OS code 80 when fallback persistence tried to reuse the fixed `.next` left by a failed replacement. This localized checkpoint poisoning and error masking; it did not establish which external OS reader caused the transient access conflict. The process-enumeration and larger-timeout hypotheses were not supported. All tagged diagnostics were removed from product code.

Three deterministic checkpoint regressions failed before repair (`checkpoint-red-1.log`): a historical `.next` blocked persistence; a real failed replacement retained attempt-owned scratch; and a reader denying delete sharing for 50 ms caused persistence to fail. Repairs use exclusive unique sibling scratch, preserve historical files, clean only the current attempt's failed scratch, and retry Windows replacement errors 5/32 for a bounded 250 ms. Successful rename does not trigger scratch deletion. Other failures remain failures.

Stop recovery preserves the original error even when writing `unknown` also fails, and never claims stopped/takeover evidence. A real held-reader stop regression verifies original OS code 5 and subsequent successful physical stop. The release double-fault regression now injects a real missing-parent write failure and asserts that it occurred. The older atomic-checkpoint regression now blocks actual replacement rather than seeding a fixed scratch name. Physical identity checks, stop deadline values and stopped-evidence assertions remain strict.

An independent fixture race was also observed: file existence preceded complete `breakaway.json`, producing an EOF parse error. The producer now renames a complete JSON file into place. Assertions and the existing fixture deadline are retained.

## Two follow-up Spec repairs

The retried independent review of `9012ecb` succeeded and reported two P2 findings. The other three original repairs—semantic approval comparison/recovery, invalid knowledge-key rejection before writes, and Session source-baseline selection—remained consistent with the requirements.

- Unknown Codex requests arriving before the `turn/start` response were buffered while the peer waited for an unsupported-method response. Unsupported requests are now answered before early-message buffering. A real stdio peer waits for `-32601` before returning `turn/start`, covering the mutual-wait sequence. Supported malformed approvals remain strict.
- A card declaring `overrides` could escape its same-concept alternative group. Eligible pitfalls now belong independently to concept groups and declared override groups. The HTTP/context regression covers one of two same-concept cards declaring an override; complementary concepts sharing scope remain admissible.

Both new failures were observed before repair: 2 failed/1 passed selected cases (`spec-red.log`). After building the changed workspace packages, 9 selected regressions passed (`spec-green-built.log`), including compatible unknown payloads, strict approvals and complementary cards. An intermediate run against previously built package outputs still failed the override case; it is retained as `spec-green.log` and is not counted as repaired-source validation.

## Final validation

Full local logs remain under ignored `target/pr-16-round4`.

- Three complete Windows native runs with the default test concurrency each passed 34/34: 4 unit tests, 9 lock tests and 21 runtime tests (`native-default-1.log` through `native-default-3.log`).
- Serial control passed 34/34 (`native-serial-1.log`).
- Rust format check and Windows all-target Clippy with warnings denied passed (`fmt.log`, `clippy-windows-1.log`).
- TypeScript build, lint, shared UI bundle and tracked whitespace check passed (`build.log`, `lint.log`, `bundle.log`, `diff-check-final.log`).
- Full `pnpm exec vitest run --maxWorkers=2` passed 351 tests with 2 skips, exit 0, in 424.35 seconds: 32 files passed and one skipped (`vitest-full.log`). T07 measured 742.698 ms with the unchanged 5,000-document workload and 1,000 ms threshold.
- Source hashes were checked before committing: all eight changed source/test/documentation files matched the validated tree (`validated-file-hashes.json`); the native executable hash is retained separately (`native-binary-hash.json`).

Final independent Spec review at `fbcefa94038a844c9fffcd03e8f1815e90634587fbd4d8ffd9597988bccc7d94`: **0 actionable findings**, P0/P1/P2/P3 = 0/0/0/0. It rechecked the original five issues, both follow-up findings, checkpoint persistence and stop error handling. The committed source matches the reviewed snapshot. This was a source-only review; the reviewer did not run tests or builds and did not use the parent's test receipts as proof of source correctness. Its full result is retained locally as `final-spec-review.md`.

## Limits

Passing repeated Windows runs does not identify the external reader behind OS error 5, prove power-loss durability, or establish real macOS acceptance. Storage failure can still prevent a durable `unknown` checkpoint; original errors and uncertain evidence are preserved. Real macOS execution and human #26 T02 remain open. Production `code_write`, R11 and R14 remain disabled, and the documented sub-phase boundaries remain. Hosted checks were absent before publication; local validation is not CI acceptance. No merge or issue closure is performed.
