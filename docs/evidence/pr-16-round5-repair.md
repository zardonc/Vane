# PR #16 round-five namespace and fixture repairs

Date: 2026-12-29. Review base: `bb6c9efe6c3311702a309b007f7fe10174b0679163bda79ca316446a753e8305`.
Code/test commit: `124ef8cca429f2be9f5b8c1ee52b94fce334bbe94f414b2a92b8f49f93d3c315`.
Native fixture commit: `5318cc3d2529d013543701bb8ad44aea4a7c2773c5898d3e7608dd2bdc1c18f4`.
The subsequent publication commit adds this evidence document to the validated source tree.

## Two confirmed P2 repairs

Knowledge identity is the complete `[packId, conceptId]` key. Grouping by short `concept_id` had caused independently confirmed, fresh L3 pitfalls with the same filename in separate packs to exclude each other. Implicit concept groups now use the full serialized key. A shared explicit override target still identifies alternatives; stable/fresh eligibility and confirmed L3 mounting requirements are preserved.

The new factory regression follows the user's one-pack/two-pack scenario with actual source/environment content receipts and mount confirmations, checking scoped default and inspection results. It was red with the prior grouping (`namespace-red.log`). After repair, all nine baseline tests passed (`namespace-green.log`); a copy of the user's original reproduction script in the new evidence directory reports one result for one pack and two results for two packs (`l3-namespace-repro.json`). Original user evidence is preserved.

The earlier HTTP regression had incorrectly treated matching short names in different packs as a conflict. It now checks independent pack identities, one explicit override, and two candidates with a shared explicit override target. Independent advice is admitted and injected; explicitly related alternatives are excluded from default retrieval and Agent input while remaining inspectable. Four HTTP/context regressions passed (`http-green-tiers.log`). The assertion checks actual tiers sent to the Agent: inspection candidates can retain excluded content and do not establish injection. Intermediate assertion failures against the full preview JSON are retained and are not counted as passing validation.

Both native descendant-service scenarios now use the same service fixture. It closes a complete `service.json.next` and renames it into place, so file existence is a valid publication barrier. A deterministic native regression interposes a release barrier between payload opening and writing, using the actual service fixture: the consumer cannot see the final path while unwritten, then parses complete JSON, connects to the real TCP service, and confirms physical stop. This test failed on the original fixture (`publication-red-1.log`, 21 passed/1 failed). The original user EOF occurred before stop assertions; this fixture repair does not claim another native production-stop change.

## Validation

Complete local logs are retained under ignored `target/pr-16-round5`.

- Three full native runs with default concurrency each passed 35/35: 4 unit tests, 9 lock tests and 22 runtime tests (`native-default-1.log` through `native-default-3.log`).
- Serial native control passed 35/35 (`native-serial-1.log`). Existing stop deadlines, ownership checks, descendant/service exit assertions and uncertain evidence behavior are preserved.
- Windows all-target Clippy with warnings denied and Rust format check passed (`clippy-1.log`, `fmt.log`).
- TypeScript build, lint, shared UI bundle and whitespace checks passed (`build-final-tiers.log`, `lint-final.log`, `bundle.log`, `diff-check-final.log`). An initial test tuple typing failure was corrected before these passing checks.
- Full `pnpm exec vitest run --maxWorkers=2` passed 353 tests with 2 skips, exit 0, in 440.75 seconds (32 files passed, one skipped). T07 measured 568.389 ms with the unchanged 5,000-document workload and 1,000 ms threshold (`vitest-full.log`).
- Source hashes match the reviewed and tested five-file snapshot (`validated-file-hashes.json`); the native executable hash is retained in `native-binary-hash.json`.

Fresh independent Spec review of the five-file repair, including the final tiers assertions: **0 actionable findings**. The reviewer checked complete pack-scoped identity, explicit override semantics, L2/L3 admission requirements, atomic fixture publication and the deterministic barrier. This was source-only: tests and builds were performed by the parent, not independently repeated by the reviewer (`spec-final.md`).

## Limits

These results supersede the prior cross-pack short-name assumption; prior review and validation receipts remain historical evidence. Real macOS and #26 human acceptance have not been performed. No power-loss durability, complete specification acceptance, or production code_write capability is claimed. Hosted checks were absent when read; local passing tests are not CI evidence. No merge or issue closure is performed.
