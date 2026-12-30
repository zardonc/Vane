# ADR-0002: OKF identity and installed driver protocol findings (P1-01)

> 2026-12-27: Historical protocol evidence is retained with its original versions and measurements. The new Phase 1 realignment and [ADR-0003](./0003-workspace-isolation-and-trust-model.md) replace the old M0/downstream implementation gates and estimator guidance; these recordings do not establish current platform acceptance. Accepted OKF identity and observed wire contracts remain reusable.

- Status: M0 evidence ready for user validation; downstream implementation remains gated.
- Date: 2026-12-25. Issue: zardonc/Vane #2, part of #1.
- Verified integration base: `de39d87bca4d85c73d501230745d0a84f40c3d99967eebebeae5e093c0452253`.
- Prior research preserved from `9ad2bedf4fd06e70f92f5108ab1b88c10df97328fb725a528c9cdf65c439b753` (cherry-picked as `2079b5b`).
- Original approval blockers resolved. No #3/#6 implementation, parent merge, PR, issue closure or subagents.

## Accepted OKF interpretation

The user approved strict OKF v0.3 case-sensitive protocol identity. Resolve document-relative
and bundle-root-relative paths **before** normalization; Windows filesystem lookup and case
collisions are separate host concerns. The P1-02 local plan and GitHub issue #3 now state this.

Primary source: [OKF SPEC.md](https://github.com/open-knowledge-format/open-knowledge-format/blob/dfef2d1572aba0f9a1b7d305f6cf02836b62cce1/SPEC.md),
version 0.3, commit `dfef2d1572aba0f9a1b7d305f6cf02836b62cce1`,
Git blob `0dc3f7aa0fc710e588ba918eb115935d41eb2943`.

| Field | Verified rule | Section |
| --- | --- | --- |
| `type` | Nonempty type identifies a concept; only always-required key; unknown types accepted. | 3.2, 4.1 |
| Concept ID | Bundle-relative file path without `.md`; case-sensitive. | 2, 6 |
| `status` | Missing defaults to `stable`; unknown values must not imply stable. | 5.4 |
| `superseded_by` | Optional top-level replacement path, meaningful for deprecated concepts; path-field resolution applies. | 5.4, 6.2 |
| `stale_after` | RFC 3339 with offset or date-only at UTC day start; invalid values must not imply fresh. | 5, 5.5 |
| Paths | Case-sensitive URI references; leading `/` is bundle-root-relative, others use the containing file. | 6 |

From `metrics/old.md`, `replacement.md` resolves to `metrics/replacement`, while
`/replacement.md` resolves to `replacement`. `Metrics/Revenue` and `metrics/revenue`
remain different identities. Dropping the leading slash before resolution discards its meaning.
URI-reference interpretation and Windows filesystem lookup must remain distinct.

The original source snapshot is retained at
`C:/Users/inthe/AppData/Local/Temp/vane-p1-01-research-20261225/okf-SPEC.md`,
SHA-256 `a1fcc51be23fce5c1e4e198f0a71af6046a5286503959caa4009311f74fac3f1`.
The pinned GitHub source reproduces it without relying on temporary files.

## Approved probe boundaries

The user approved bounded CLI testing against controlled stdio peers, sanitized recording
output, and opt-in real installed CLI probes. Implementation lives only under
`packages/agent-gateway/src/probe/`; these are investigation tools, not production drivers.

- NDJSON handles fragmented/coalesced lines, CRLF, out-of-order numeric IDs, and distinct
  client/server request namespaces. Codex responses omit `jsonrpc`; ACP includes it.
- Deadlines: 5 seconds for controlled peers, 45 seconds for installed CLIs. Inbound line limit:
  256 KiB; cumulative recording: 4 MiB / 4,096 messages. Stderr is drained and discarded.
- Invalid message shapes/JSON, oversized input, floods, RPC errors, startup failures, exit
  and timeout fail the probe. Windows children launch hidden; cleanup uses `taskkill /t /f`.
  Tests exercise descendant cleanup after success, timeout and unexpected parent exit.
- Free text, local paths, model/provider values and credentials are removed; sensitive
  environment/header containers are removed entirely. String IDs become stable aliases.
  Numeric usage and protocol structure remain. Raw stderr/configuration is never archived.
- SHA-256 is compared before/after for effective `CODEX_HOME/config.toml` (default
  `~/.codex/config.toml`) and `~/.gemini/settings.json`, including absence. All real
  recordings report equality; wrapper recordings retain hash pairs. No credentials, global
  MCP registrations or global configuration were modified.
- Real CLIs may write their own runtime logs/session/cache data. Codex uses an ephemeral
  read-only thread with `approvalPolicy: never`. ACP advertises no client filesystem or
  terminal support. The prompt forbids tools/files/commands; no permission request is approved.
  Existing CLI customizations can still initialize their own MCP servers/hooks.

## Installed versions and primary references

| Component | Verified version / pin | Evidence |
| --- | --- | --- |
| Codex | `codex-cli 0.177.4` | Real initialize, one thread/turn and MCP-isolation recordings. |
| agy | `1.6.4` | Installed executable, real ACP initialize and one session/prompt. |
| Node / pnpm | `v26.13.1` / `12.30.1` | `manifest.json`. |
| Codex primary docs | `f8cc658d4616a071489aa0d2d67a04b57cb20412` | [app-server README](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/app-server/README.md). |
| ACP primary docs | `4c9d154b65e8b47947892e825d7b4e1c8ffaad1b` | [protocol repository](https://github.com/agentclientprotocol/agent-client-protocol/tree/4c9d154b65e8b47947892e825d7b4e1c8ffaad1b). |

Context7 supplied official Codex, ACP and MCP references before new protocol code.
Web lookups returned no usable content; pinned GitHub sources and generated installed
schemas supplied the verified contract instead. The docs revisions are **not** claimed
as the installed binary source commit: `--version` does not expose that SHA.
`manifest.json` records SHA-256 identifiers for schemas generated by the installed
`codex app-server generate-json-schema --experimental`.

## Real Codex lifecycle and event mapping

`codex-handshake.json` and `codex-lifecycle.json` are real installed-CLI recordings.
The lifecycle probe made exactly one model turn requesting `OK` without tools.

| Wire method / result | Actual fields | Later driver interpretation |
| --- | --- | --- |
| `initialize` | `result.userAgent`, `codexHome`, `platformFamily`, `platformOs` | Handshake success; send `initialized` next. |
| `thread/start`; `thread/started` | `result.thread.id`; `params.thread.id` | External Session ID; ephemeral thread, initial `idle`. |
| `turn/start`; `turn/started` | `result.turn.id`; `params.turn.id`, `threadId` | External Turn ID; `inProgress`. |
| `thread/status/changed` | `params.threadId`, `params.status.type` | `active` / `idle` Session transitions. |
| `item/agentMessage/delta` | `params.threadId`, `turnId`, `itemId`, `delta` | Assistant text stream (text redacted). |
| `item/completed` | `params.item`, `contentTokenCount` | Completed output item and optional token count. |
| `thread/tokenUsage/updated` | `params.tokenUsage.total`, `last`, `modelContextWindow` | Native cumulative and latest-call usage. |
| `turn/completed` | `params.turn.id`, `status`, `error`, `durationMs` | Terminal Turn; measured `completed`, null error. |

Measured `total` and `last`: `totalTokens=24559`, `inputTokens=24554`,
`cachedInputTokens=3840`, `cacheWriteInputTokens=0`, `outputTokens=5`,
`reasoningOutputTokens=0`; `modelContextWindow=258400`.
These are this customized session's measurements, not model defaults.
No `contextTokens` field or compaction signal was observed. Lifetime total is not
context occupancy. Later guards can use reported input conservatively and ADR-0001's
deterministic estimator/turn cap when exact occupancy is unavailable.

## Codex session-scoped MCP: supported

`codex-mcp.json` is a real Codex transport recording against a **controlled local,
discovery-only MCP peer**, not an installed agent or third-party MCP service.
No model or tool invocation occurred.

1. `thread/start.config.mcp_servers.vane_probe` supplies the controlled Node stdio
   server command to an ephemeral/read-only thread.
2. `mcpServerStatus/list` with that `threadId` and `serverName: vane_probe`
   discovers `vane_probe_ping` and server tool capabilities.
3. A second ephemeral thread in the same process, with no override, returns `data: []`
   for the same server. The registration did not leak.
4. Global configuration hashes match. `mcpEvidence` reports discovery, isolation and
   `modelCalls: 0`. The PowerShell reproduction wrapper independently passed this check.

P1-06 can use this per-thread config route; no global registration/config fallback is
necessary. This establishes discovery/isolation, not invocation, resume/restart persistence
or support across CLI versions.

## Real agy ACP lifecycle and event mapping

Launch: `agy.exe acp --stdio --disable-telemetry`. ACP v1 initialize succeeds.
The handshake advertises session load/resume/close/list/fork, HTTP MCP and
`_meta.antigravity.turnUsage`. Advertised operations beyond the recorded flow were not tested.

| Wire method / result | Actual fields | Later driver interpretation |
| --- | --- | --- |
| `initialize` | `result.protocolVersion=1`, `agentCapabilities`, `agentInfo` | ACP handshake; no Codex `initialized` acknowledgement. |
| `session/new` | `result.sessionId`, `models`, `modes`, `configOptions` | External Session ID and runtime options. |
| `session/update` | `params.sessionId`, `update.sessionUpdate` | Session stream discriminator. |
| `available_commands_update` | `update.availableCommands` | Command catalog, not assistant output. |
| `agent_message_chunk` | `update.content.type/text`, `messageId` | Assistant text stream. |
| `usage_update` | `update.used`, `size`, optional `_meta.antigravity.turnUsage` | Native context occupancy/capacity plus per-turn usage extension. |
| `session/prompt` response | `result.stopReason`, `result.usage` | Terminal Turn and usage; measured `end_turn`. |

Measured final context: `used=17939`, `size=1048576`; an earlier update reported `used=0`.
Both the extension and prompt response reported `inputTokens=17897`, `outputTokens=42`,
`cachedReadTokens=0`, `cachedWriteTokens=0`, `thoughtTokens=40`, `totalTokens=17939`.
No compaction signal was observed. If another installation omits native occupancy,
ADR-0001's estimator and turn cap apply; missing usage must not become invented numbers or zero.

## Reproduction and manual M0 validation

Run from the repo root on Windows with installed/authenticated CLIs:

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm run typecheck
pnpm run lint
pnpm run build

# Zero model calls; results contain matching global-config hash pairs.
pwsh -NoProfile -File scripts/probe-protocols.ps1 -Live -HandshakeOnly

# Exactly one short model turn per invocation.
pwsh -NoProfile -File scripts/probe-protocols.ps1 -Driver codex -Live
pwsh -NoProfile -File scripts/probe-protocols.ps1 -Driver agy -Live

# Zero model calls; real Codex discovers controlled MCP only in the injected thread.
pwsh -NoProfile -File scripts/probe-protocols.ps1 -Driver codex -Live -McpOnly

codex app-server generate-json-schema --experimental --out target/codex-schema
gh api 'repos/open-knowledge-format/open-knowledge-format/contents/SPEC.md?ref=dfef2d1572aba0f9a1b7d305f6cf02836b62cce1'
```

The wrapper requires `-Live`; direct CLI requires `--opt-in`. It resolves the actual
Codex PowerShell launcher / agy executable, launches hidden windows, archives sanitized
JSON under `target/protocol-probes/`, and fails on unsuccessful probes.
Existing authentication is required; the script never changes credentials to make a probe pass.

Review the five recordings and manifest: `ok=true`, `configUnchanged=true`,
matching thread/turn IDs, native usage, agy `end_turn`, and injected MCP catalog versus
empty clean-thread catalog. Default tests spawn controlled peers only.
Observed red/green slices include initial CLI framing, invalid shapes, sanitization,
opt-in gating, controlled MCP discovery, client/server ID isolation, recording flood limits
and timeout cleanup evidence. Existing bounds also passed malformed JSON, oversize,
RPC errors, startup/exit/timeout and descendant-cleanup regressions.

## M0 handoff and limits

Final verification on 2026-12-25: `pnpm run typecheck`, `pnpm run lint`, `pnpm run build`
and `pnpm test` all exited 0. The controlled CLI suite passed **16/16** tests (19.23 seconds).
`git diff --check` passed. Both PowerShell handshake reproductions and the zero-model
MCP-isolation reproduction passed; all five archived real recordings have `ok=true`
and `configUnchanged=true`. Latest local integration tip remained the verified base above.

M0 technical evidence is complete and reviewable; **user M0 validation remains pending**.
No new unresolved protocol decision remains. No #3/#6 implementation should begin before validation.

This evidence covers the installed Windows versions, with two real model turns total.
Some pre-existing global MCP servers/hooks reported startup/run failures while both requested
turns completed; private diagnostics were discarded and those integrations were not altered.
Hash coverage is the two named configuration files, not every CLI runtime file.
Windows descendant cleanup was exercised for success, timeout and unexpected parent exit;
non-Windows descendant cleanup is not claimed. MCP invocation, session resume, cancellation,
permissions and compaction behavior require later driver validation.
