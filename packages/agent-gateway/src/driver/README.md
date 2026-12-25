# P1-05 public contract and staged verification

Import all interfaces, ReplayDriver, AgentDoctor and discoverExecutables from
`@vane/agent-gateway`. Source-only verification below works before a package build.

## Executable checks (repository root)

```powershell
pnpm --filter @vane/agent-gateway demo:replay
pnpm exec vitest run packages/agent-gateway/tests/replay-offline.test.ts
pnpm exec vitest run packages/agent-gateway/tests/doctor.test.ts
pnpm --filter @vane/agent-gateway test
pnpm run typecheck
pnpm run lint
pnpm run build
```

The demo prints JSON with `mode: offline-controlled`. The first replay has
`turn_started`, `permission_requested`, `permission_resolved` (`allow`), one
`text_delta`, then `turn_completed` (`interrupted`). The suppressed text never
appears. A new Runner's Session receives the supplied deterministic handoff and
ends `completed`. Doctor prints one `codex` identity with two entries, a yellow
state and `ready: false`: native Codex is outside the demo policy, and the
synthetic wrapper's authentication is unknown. These are controlled diagnostics,
not installed-tool findings. Every command exits 0 when successful.

T05 intercepts all seven Node child-process entry points and requires **zero calls**
for dispatch, permission approval, steer rejection, interruption and handoff.
The full gateway suite additionally preserves all 16 M0 controlled-peer tests;
those investigation tests intentionally launch controlled child processes.

## Driver semantics

- Session handles are driver-owned, readonly, and bound to one Task and Runner.
  Only idle Sessions resume. Interruption, permission denial, abandoned streams
  and disconnects taint a Session; close cancels a pending permission wait.
- Turn events are a single-consumer AsyncIterable with immutable identity and
  nested data. Sequence numbers increase within each Turn. In-process Driver
  construction order and Session creation order determine unique replay IDs;
  there are no clocks or random IDs. These IDs are not persistent across restart.
- Scripts are snapshotted. A script factory receives frozen Turn input (including
  caller-generated `handoff`) and must be deterministic. ReplayDriver never
  summarizes via a model or performs the scripted filesystem writes.
- `steerTask` always rejects unsupported steering with `requiresHandoff: true`;
  stale values of any of the four ExecutionIdentity fields are rejected first.
  Stale/inactive commands return `requiresHandoff: false`; they must not trigger
  execution changes on a newer Turn.
- Permission requests suspend output until the supplied callback resolves. Missing
  callbacks deny permission. Interruption releases the stream even if the callback
  never resolves; the driver cannot cancel work inside a caller's callback.
- `disconnected` is terminal, with `retrySafe: false` and `writeReceipt: lost|none`.
  Later scripted events are suppressed. The old Session cannot dispatch again.
  Durable deduplication and recovery cards belong to the future orchestrator.
- `usage.lifetime` is monotonic Session accounting, including across Turns.
  `lastCall`, `contextTokens` and `contextWindowTokens` have separate meanings.
  Lifetime totals never imply exact context occupancy; omitted occupancy stays
  omitted. Invalid/backwards lifetime counters reject the stream and taint it.
  `provider_compaction` is a signal; rotation remains the SessionManager's job.

## Doctor boundaries and evidence

`AgentDoctor` takes injected `DoctorOperations` for executable discovery, bounded
version execution, authentication and handshake probes. `discoverExecutables`
implements ordered Windows PATH/PATHEXT and POSIX PATH search with an injected
executable/permission check. No credentials, global settings or process execution
are accessed by the Doctor core. The host must supply read-only, bounded probes;
P1-06 owns actual native/ACP protocol adapters. Unknown authentication must not be
inferred from a successful handshake.

Version policy is explicit: numeric `minInclusive`, `maxExclusive` and a nonempty
evidence explanation. No default production range is asserted. Unsupported,
unparseable, prerelease or unconfigured versions block execution with yellow;
missing executables/discovery failure are red. A group is green/ready only if at
least one entry is supported and both its probes explicitly return `ok`. Each
entry retains diagnostics so an unhealthy wrapper is never presented as ready.
`codex` and `codex-acp` are always one canonical identity, not two concurrency
slots. Probe exceptions become safe generic guidance; raw errors are discarded.
Probe-returned guidance is a trusted safe-text boundary.

M0 ADR-0002 and `fixtures/protocol-samples/manifest.json` measured Codex 0.177.4
and agy 1.6.4. They establish those observations only. The native usage fixture
contains lifetime total 24,559, input 24,554, output 5, cached input 3,840 and
context-window 258,400; it contains no exact occupancy or compaction. The contract
test uses those measured values and explicitly synthetic subsequent increments
and compaction. No claim is made about production cancellation, permissions,
resume, compaction or every installed OS/tool combination.

## Red-green evidence

Each slice was run red before its implementation, then green: missing ReplayDriver;
permission resolution emitted text instead; interruption timed out with an unresolved
approval and stale controls returned unsupported; disconnect continued after a
lost receipt; backwards lifetime usage resolved; missing AgentDoctor; Codex wrapper
dedup returned two groups; probe exceptions escaped; missing PATH discovery; script
factory was not iterable for handoff; mutable scripts changed replay output;
discovery/version exceptions escaped; distinct Drivers collided on Session IDs.
Stale steering also incorrectly recommended handoff before the final fencing slice.
All these public behavior regressions remain in the executable tests.

Changes are confined to agent-gateway. M0 probes and fixtures, knowledge-factory,
orchestrator, root configuration and the lockfile are preserved. Staged user and
parent integration validation remains separate from these automated checks.
