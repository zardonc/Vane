# P1-06 native drivers and staged acceptance

Import `CodexAppServerDriver`, `AcpDriver`, their readonly options and `AgentDriver`
from `@vane/agent-gateway`. Each Session owns a separate stdio process tree and is
bound to one `(Task, Runner, cwd)`. Handles cannot be imported into another Driver.
Resume accepts only an idle, owned handle; it invokes the native operation and
never creates a replacement session on failure. Durable restoration after daemon
restart is outside this contract. The future SessionManager owns rotation policy.

Commands, arguments, environment and MCP configuration are injected by the host.
The Drivers do not discover wrappers, authenticate, change credentials or write
global configuration. Default Codex sandbox is `read-only`, approval policy is
`never`; a host can explicitly choose `workspace-write` / `on-request`. Production
permissions and write-scope enforcement remain the host's responsibility. A host
must validate its executable and configuration with Agent Doctor before dispatch.

Codex uses `initialize`, `initialized`, `thread/start`, `thread/resume`,
`turn/start`, `turn/interrupt` and `thread/unsubscribe`. MCP is supplied only as
`thread/start.config.mcp_servers` and the same override on resume. Failure never
falls back to a global registration or a different tool. M0 demonstrated
thread-scoped discovery and isolation; invocation and restart persistence are
not established by that evidence. An ephemeral Session is available for probes;
resuming ephemeral history after process exit is not claimed.

ACP uses the installed `@agentclientprotocol/sdk` 2.16.1 v1 `/unstable` entrypoint
and its actual `client().connect(stream)` / `connection.agent.request()` APIs.
Older Context7 examples use `ClientSideConnection`, absent from this pinned
package. Installed declarations and schema are the implementation reference.
`session/resume` is used only when advertised; otherwise an advertised
`loadSession` enables `session/load`. An advertised operation that fails is not
silently replaced. `session/close` is capability-gated; all closes also remove
the owned process tree. Session MCP is passed to new/resume/load, with HTTP/SSE
capabilities checked before use. No provider-specific launch policy is assumed.

## Events and permission boundaries

Events retain the immutable caller ExecutionIdentity; native thread/turn IDs are
used only for wire routing. Sequence numbers increase per Turn. Codex retains
notifications that precede the `turn/start` response and filters other thread or
turn IDs. ACP has Session-scoped notifications without a standard Turn ID; one
prompt at a time and a tainted Session after cancellation prevent old prompt
updates from entering a later Run. Unsupported steering returns structured
`rejected/unsupported/requiresHandoff: true`; Workspace, owner incarnation and all execution revision fields are
rejected first. Foreign or inactive handles cannot control an execution.

Text streams as `text_delta`. Codex native `total` and `last` become lifetime and
lastCall; modelContextWindow is capacity, never occupancy. ACP `used`/`size` become
contextTokens/contextWindowTokens, including a genuine reported zero. Its
reported cumulativeUsage is lifetime accounting; agy `antigravity.turnUsage` and
prompt-result usage are recognized per-turn counters, accumulated once per Turn
without double counting repeated snapshots. Missing/partial counters stay
missing. Therefore `usage.lifetime` is optional in the existing readonly public
event: occupancy-only ACP updates cannot truthfully supply lifetime accounting.
Replay guards this optional field; its existing accounting behavior is unchanged.
Backwards or invalid lifetime accounting fails and taints the Session.

Codex `contextCompaction` completed items and legacy `thread/compacted`, and ACP
completed `compaction_update`, become `provider_compaction`. Token decreases alone
do not imply compaction. No estimator or context-rotation logic is added here.

Command/file approvals and ACP permissions suspend through `onPermission`.
Descriptions are generic safe text; raw commands, paths, config and private
stderr are not logged. The host must associate the callback with its validated
operation before approving. Missing/throwing callbacks deny. ACP chooses only
`allow_once`, never persistent approval; unknown permission methods are rejected.
Codex returns only `accept`/`decline`, never policy amendments or session grants.
Permission denial, interruption, disconnected transports and abandoned streams
taint the Session. Interrupting or closing releases an unresolved callback wait;
the Driver cannot cancel code inside the caller's callback. Disconnect is terminal
and `retrySafe: false`; uncertain writes conservatively report `writeReceipt: lost`.

## Bounds and process ownership

The stdio supervisor stays alive when its provider exits so cleanup can remove
its descendants. Processes and Windows cleanup launch hidden. Stderr is drained
and discarded. There is no raw message history. NDJSON limits are 256 KiB per
message and 4 MiB / 4096 received messages per connection; queue limits are 4096
events. RPC/Turn deadlines default to 45 seconds, configurable up to 60 seconds.
Close/interrupt protocol waits are bounded to one second where applicable, then
process cleanup has a five-second deadline. Windows uses `taskkill /t /f` against
the owned supervisor; POSIX uses a dedicated process group. This does not claim
cleanup of unrelated or deliberately detached processes. Exhausted connections
fail closed and require a fresh Session and caller-produced handoff.

Windows process inventories require terminating CIM errors and no error output.
An unavailable inventory reports `cleanup_inspection_failed`; an error accompanied
by an empty JSON array cannot establish that owned processes have exited.

## Executable validation

From the repository root, with pinned dependencies installed:

```powershell
pnpm --filter @vane/agent-gateway test
pnpm test
pnpm run typecheck
pnpm run lint
pnpm run build
```

Default tests launch only explicitly synthetic stdio peers. The shared Driver
Contract Suite covers Replay/Codex/ACP dispatch, Task/Runner isolation, immutable
identity, stale control rejection and lifecycle. Additional native contracts
cover permissions/cancellation, usage/compaction, resume/load capability gates,
early envelopes, MCP injection, disconnects and abandoned streams. The public
transport tests cover malformed/oversized/flooded input, startup/stall failures
and owned-process cleanup, including unexpected provider exit on Windows.
Peers derive their envelope shapes from M0 sanitized recordings and installed
schemas; their text, IDs, approvals, compaction and failure scenarios are synthetic.

The required live demo is deliberately gated and makes one short model call:

```powershell
$env:VANE_LIVE_AGENT_TEST = '1'
pnpm --filter @vane/agent-gateway test
Remove-Item Env:VANE_LIVE_AGENT_TEST
```

It resolves the locally installed Codex launcher, asks for `OK` without tools,
collects normalized events and closes its read-only ephemeral Session. Expected:
terminal `turn_completed/completed`, at least one text delta, matching before/after
hashes for effective Codex config and Gemini settings, and zero captured owned
processes alive after cleanup. Output is sanitized JSON at
`packages/agent-gateway/target/driver-evidence/live-codex.json` when using the
filtered gateway command; text and IDs are redacted/aliased, numeric
usage and configuration hashes remain. Default tests skip this demo. On live
failure, inspect that safe evidence; do not substitute a tool or change
credentials/global settings. Real CLIs may update their own runtime caches/logs.

ACP provider coverage is intentionally limited: M0 recorded installed agy 1.6.4
initialize/new/prompt, native occupancy and usage. This implementation's ACP
contracts use synthetic peers through the real SDK. Resume, cancellation,
permissions, compaction, MCP invocation and Claude-ACP remain mock-only unless
separately validated with the actual provider. No new ACP model call is required
for this stage. Parent integration and user manual acceptance remain outstanding.

## Native-owned engineering Driver sessions (#27)

Codex (and the shared stdio transport) can opt into `owned: { platform, request }`,
using the same `NativeRuntimePlatform`/`vane-mcp` binary. The request must include
the exact six-field execution identity and engineering purpose. The native owner
launches the protocol supervisor, records its birth identity before release, and
contains its actual provider/descendants. A bounded private loopback channel
authenticates that supervisor and checks native membership before sending the
provider launch configuration. Protocol/configuration data is transient, never
included in runtime sidecars or diagnostics. Production task/code-write dispatch
is not wired by this option.

The TS authority supplies registered workspace roots through
`new NativeRuntimePlatform(binary, knownWorkspaceRoots)` or the request's
`discoveryRoots`; the current workspace parent is included automatically.
Previously registered roots must remain in that inventory after relocation.

`ownedRuntimeFor(turn)` exposes the adapter's actual binding.
`OwnedExecutionController` rejects another runtime, an older/newer execution
identity, and dispatch/receipts after the shared runtime fence. Rebuilding the
controller preserves stopping/unknown/stopped state. The Driver checks the bound
six-field identity and running phase before sending a turn. Interrupt acknowledgement
does not consume the remaining grace interval; the native owner performs bounded
escalation and physical exit verification. Protocol disconnect cannot substitute
for that result or start a competing stop while it is active.

Engineering regressions use the real Codex adapter with deterministic stdio
provider processes, including a surviving TCP-service descendant. They make no
paid model call and establish neither T02 human acceptance nor actual installed
Codex/ACP compatibility on macOS. Existing unowned adapters retain their earlier
cleanup boundary. R09/#26, production code_write and R11/R14 remain closed.
