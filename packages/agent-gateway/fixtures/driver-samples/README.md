# P1-06 verification evidence

Recorded on Windows, 2026-12-25. Prepared branch `t3/codex-acp-drivers` started at
integration `4d39cf12125932bac352255928026e997f10d3be3f976dc99c6d3cfb9d65b653`.
`git merge --ff-only feat/phase-1-foundation` reported `Already up to date.`
No dependency, lockfile, root configuration or knowledge-factory changes were needed.
Before handoff, the latest integration tip advanced to
`1ee85642c5ef0eefab63015083c017a06cbd1bb414b1b4ea09bd30628e70d0d8` (P1-03).
The implementer fast-forwarded to it; those knowledge-factory changes come from
the parent integration branch, not this issue's patch.

The following are the actual vertical red/green observations at the approved
AgentDriver and bounded stdio seams. Commands were run from the repository root.
No private-internal tests or child agents were used.

| Slice | Red command / observation | Green observation |
| --- | --- | --- |
| Codex text dispatch | `pnpm exec vitest run packages/agent-gateway/tests/native-contract.test.ts`: exit 1, `CodexAppServerDriver is not a constructor`, 1 failed | Same command: 1 passed; root typecheck passed. |
| ACP shared dispatch | Same command: exit 1, `AcpDriver is not a constructor`, 1 failed / 2 passed | 3 passed through Replay/Codex/ACP. |
| Native usage and compaction | Same command: exit 1, Codex usage was `[]`, ACP occupancy was `undefined`, 2 failed / 3 passed | 5 passed; required token values come from the M0 envelopes. |
| Permission suspension/default denial | Same command: exit 1, Codex produced `disconnected`, ACP produced `text_delta` instead of `permission_requested`, 2 failed / 5 passed | 7 passed; unresolved callback and default denial tested at the public stream. |
| Early Codex envelopes and thread MCP | Same command: exit 1, early text became `disconnected` and injected MCP was `MCP absent`, 2 failed / 12 passed | 14 passed; identity, Task/Runner isolation and native resume regressions also passed. |
| Cancellation/close/abandon/disconnect | Same command: 20 passed; then root typecheck/lint passed | These are shared behavior regressions on the implemented public seams, not an artificial red claim. |
| Provider exit with a living descendant | Same file with `-t 'owned descendants'`: 1 passed / 20 skipped | Native supervisor cleanup already met this regression; no artificial failing claim. |
| ACP session MCP | Same file with `-t 'ACP injects'`: exit 1, `MCP absent`, 1 failed / 24 skipped | Same target: 1 passed / 24 skipped; typecheck/lint/build passed. |
| Live cleanup discrepancy | First gated gateway run: 63 passed / 1 failed, native Turn completed, config hashes matched, all 23 captured owned processes were gone, but close reported failure | Zero-model native create/close reproduced `cleanup_failed`, then returned `cleanup: ok` after the fix. Controlled cleanup/startup regressions: 7 passed / 24 skipped. |
| Abandoning buffered completed output | Same native contract file with `-t 'buffered completed'`: 2 failed / 25 skipped; both Drivers incorrectly allowed resume after the consumer stopped before reading the terminal event | Same target: 2 passed / 25 skipped. A drained terminal event preserves reuse; premature abandonment taints and closes even if the provider already finished. |

Original workspace baseline: `pnpm test`, 43 passed, 6 files, 19.08 seconds.
Before integration advanced: `pnpm test`, 74 passed / 1 skipped, 8 passed
files / 1 skipped, 59.36 seconds. Root `pnpm run typecheck`, `pnpm run lint` and
`pnpm run build` passed. The live test is skipped without `VANE_LIVE_AGENT_TEST=1`.
Final verification on integration `1ee8564`, including the buffered-abandonment
fix: **85 passed / 1 skipped**, 9 passed files / 1 skipped, **52.94 seconds**.
Root typecheck, lint and build passed on that same implementation.

`live-codex-initial.json` preserves the initial failed gate verbatim after
sanitization. It is not presented as a successful test. The cleanup fix checks
actual captured-process liveness rather than trusting taskkill's exit code when
descendants exit concurrently, and still forces cleanup after inspection errors.
There were two zero-model native lifecycle reproductions (one before and one
after the fix). No credentials or global configuration were changed.

The final exact gated command `VANE_LIVE_AGENT_TEST=1 pnpm --filter
@vane/agent-gateway test` passed **64/64**, 7 files, 57.77 seconds.
`live-codex.json` records `ok: true`, `modelCalls: 1`, completed normalized
text/usage events, unchanged configuration hash pairs, 23 captured owned processes
and **0 residual owned processes**. Each gated invocation made one short read-only
question; this issue used **two model calls total**, because the first exposed the
cleanup exit-code defect. Neither run changed configuration or credentials.
The live run preceded the final buffered-abandonment correction; its fully drained
stream path is unchanged. The final default regressions cover that correction;
no third model call was made solely to repeat the same read-only question.

Wire shapes and token measurements are independently grounded in
`../protocol-samples/`, ADR-0002 and schemas generated by the installed
`codex-cli 0.177.4`. Codex primary documentation was read at
`f8cc658d4616a071489aa0d2d67a04b57cb20412`. Context7 was consulted before new
SDK/protocol code; its older ACP constructor examples were corrected against the
installed SDK 2.16.1 declarations. Compaction, approvals, failures and resume
behavior in the synthetic peers are controlled protocol-shaped examples, not
claims that all real providers demonstrated them.

Parent integration and user manual validation remain pending. See
`../../src/drivers/README.md` for the executable demo, expected output and limits.
