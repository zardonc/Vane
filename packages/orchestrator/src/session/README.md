# P1-07 runtime ledger and Session lifecycle

Import `RuntimeStore`, `RunnerRegistry`, `SessionManager`, their readonly record
types, and the context helpers from `@vane/orchestrator`. This package implements
the approved ledger/Registry/SessionManager seams from issue #8 and ADR-0001.

```ts
const store = new RuntimeStore('/host-owned/project/runtime/workspace.db');
store.putProject({ id: 'project', name: 'Example', cwd });
store.putTask({ id: 'task', projectId: 'project', kind: 'general', cwd });
const runners = new RunnerRegistry(store);
runners.create({ id: 'worker', name: 'Worker', driverType: 'replay',
  contextPolicy: { contextWindowTokens: 1000 } });
const sessions = new SessionManager(store, runners, runner => hostDriver(runner));
const result = await sessions.startRun({ taskId: 'task', runnerId: 'worker',
  identity, prompt: taskBrief,
  handoffCard: deterministicCallerProducedCard });
if (result.status === 'started') {
  for await (const event of result.turn.events) consume(event);
} else {
  showBlockedReason(result.blockedReason);
}
await sessions.close();
store.close();
```

The host supplies an already configured `AgentDriver`; this module never discovers
or launches an external agent itself. The factory receives the persisted Runner
configuration. No model defaults, credentials, daemon or Task engine are supplied.
`contextWindowTokens` is required; the host must select a justified capacity.

## Public boundaries

| Boundary | Behavior |
| --- | --- |
| `RuntimeStore(path)` | Creates the directory and runtime/audit tables, sets WAL/FULL/5000 ms/foreign keys on each connection. `diagnostics()` reports these settings. |
| Project and Task bindings | `putProject/getProject`, `putTask/getTask`; Task rows only hold Project, kind and cwd, with no Task state machine. |
| Supporting tables | `addTaskEdge/listTaskEdges`, `putSchedule/getSchedule`, `putAttentionItem/getAttentionItem`; scheduling/attention metadata stays caller-owned JSON. |
| `RunnerRegistry` | `create/get/list/update/remove/slots`; defaults: concurrency 1, enabled, waiting-human holds its slot, ratio .70, 20 Turns. Invalid policies reject; referenced Runners cannot be deleted. |
| `SessionManager.startRun` | Atomically reserves capacity before asynchronous driver work, creates or resumes a real handle, persists the Run/Session, and returns its single-consumer event stream. |
| `interruptRun/steerRun` | Delegate using the actual Driver-owned Turn and exact identity. Unsupported steering remains a structured rejection, with no hidden handoff dispatch. Only accepted steer text contributes to estimates. |
| `close` | Closes all owned handles, releases active reservations, and cancels partially consumed managed streams before store teardown. Repeated close is safe; cleanup errors are collected and remaining handles retained for a retry. |
| `recoverAfterRestart` | Explicit execution-ledger recovery after the former owner has stopped; missing active reservations become failed and release capacity. No Task pending-dispatch transitions are performed. |

The SQL schema is in `../store/runtime-store.ts`. The canonical Runner/Session
columns and composite Run-to-Session binding are relational; readonly snapshots
and caller-owned supporting metadata use `data_json`. Transactions use immediate
admission and synchronous writes; no driver await occurs inside a transaction.
Run identities/bindings and archived Session bindings/status are immutable through
the store API. Low-level persistence methods are for the runtime owner, not a
second scheduler. The future single-writer host must serialize ownership.

## Reuse, rotation and context

An idle Session resumes only for the same general Task, same Runner and core
command/model configuration, with a live owned handle and a passing guard.
Different Tasks never share it. A Librarian (`kb_maintenance`) creates a fresh
Session on every Run and closes it at completion. Tainted/rotated/closed history
is never revived. Changing Runner ID or core configuration, manual reset, and
failed/missing handle resume create fresh Sessions with the ADR reasons.

Context capacity is the smaller of configured and reported windows. The guard
uses the smaller of `floor(capacity * ratio)` and an optional hard token budget,
and uses the Turn cap only when reliable occupancy is absent. Only reliable `currentContextTokens` (or legacy
`contextTokens`) is occupancy, preserving a genuine zero. Last-call/lifetime usage is accounting
and never occupancy; occupancy-only updates are supported without inventing
lifetime counters. Stale native occupancy is cleared when a new Turn starts.

The deterministic accounting estimate accumulates injected prompt/handoff text, accepted
steer text, received text and normalized permission/write-receipt payloads.
ASCII contributes .25 token per character; non-ASCII contributes 1.5 per Unicode
code point. Fractional accumulation preserves estimates across ASCII/Chinese delta chunking.
Estimates do not account for hidden provider instructions or unreported tool
payloads. `reportedTokens`, `estimatedTokens`, capacity, Turn count and compaction
state are available in persisted Session records for a later UI.

Compaction/truncation is evidence and never forces capacity rotation. Unknown
occupancy uses `maxSessionTurns`; estimates and cumulative usage cannot trigger
rotation. Reliable occupancy/Turn limits record `context_limit`. The old Session
is rotated and its actual Driver handle closed before a fresh Run starts. Other
reasons are `session_tainted`, `runner_switched`, `manual_reset`, `session_lost`
and the local `librarian_fresh` explanation. The most recent stored caller-supplied
handoff is injected through `TurnRequest.handoff` and saved as `injectedHandoff`.
Card construction is the caller's job; this module never invokes a model summary.

## Slots and persistence limits

Full/disabled Runners leave a persisted queued Run with `runner_full` or
`runner_disabled`; a Task already executing reports `task_busy`. The caller can
retry a queued identity. Automatic dispatch and queue fairness belong to #9.
Waiting-human retains a slot by default; changing its Runner policy updates
suspended Run accounting atomically. If a released slot has been occupied by
another Task, permission admission records `runner_full` and never returns
`allow` to the Driver. The caller must retry after capacity becomes available.
Late approvals cannot revive terminal Runs.

Successful event completion makes a general Session idle and releases capacity.
`completionStatus: 'pending_review_changes'` also releases the Runner slot
immediately. This is execution-resource accounting only: write-scope locks,
recovery cards and all Task transitions remain #9's responsibility. Stream errors
record failed; interruption/consumer abandonment record interrupted; both taint
and close the Session.

Projects, Runner configuration, supporting records, Run identity/status/handoff
and Session measurements survive actual SQLite close/reopen. Ledger Session UUIDs
are independent of `driverSessionId` and optional native `externalSessionId`, both
of which are persisted for correlation. Persisted identifiers never recreate a
Driver-owned object. A new manager with no live handle starts fresh with
`session_lost`; explicit restart recovery also clears abandoned active slots.
The caller must ensure the former runtime owner is dead before invoking recovery.
These tests establish local file reopen and conservative restart accounting,
not native CLI restoration, power-loss durability or a production daemon lease.

## Safe demo and checks

Run from the repository root after installing the workspace dependencies:

```powershell
pnpm --filter @vane/orchestrator test
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm --filter @vane/orchestrator demo:session
pnpm test
```

The demo owns a newly created temporary directory and a real
`runtime/workspace.db` beneath it, uses only Replay, closes handles and the
database, then removes only that verified demo directory. It never reads user
runtime data. Its expected output is:

```json
{
  "mode": "offline-temporary-sqlite",
  "isolatedTasks": true,
  "reusedIdle": true,
  "librarianFresh": true,
  "ratioRotation": "context_limit",
  "oldSession": "rotated",
  "handoffDelivered": true,
  "queuedReason": "runner_full",
  "pendingReviewReleasedSlot": true,
  "finalSlots": 0,
  "allHandlesClosed": true
}
```

See `../../tests/P1-07-evidence.md` for the observed red-green history and exact
test counts. User integration-stage acceptance remains with the parent merger.
