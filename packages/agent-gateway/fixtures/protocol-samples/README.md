# Sanitized installed protocol recordings

Recorded on Windows, 2026-12-25. See ADR-0002 for source pins, mappings and reproduction.

| File | Source and measured scope |
| --- | --- |
| `codex-handshake.json` | Installed Codex 0.177.4 initialize/initialized; no model call. |
| `codex-lifecycle.json` | Installed Codex; one ephemeral read-only thread/turn and native token events. |
| `codex-mcp.json` | Installed Codex connects to a controlled discovery-only MCP peer; injected-thread catalog and clean-thread absence; zero model calls. |
| `agy-handshake.json` | Installed agy 1.6.4 ACP v1 initialize; no model call. |
| `agy-lifecycle.json` | Installed agy; one session/prompt with streamed and completion usage. |
| `manifest.json` | Exact versions, primary-source pins and installed schema SHA-256 identifiers. |

`messages` retains wire envelopes with `direction: sent|received`. Free text and paths
are redacted; sensitive containers removed; string IDs consistently aliased per recording.
Native numeric usage is measured. These are future ReplayDriver inputs, not a ReplayDriver implementation.

Peers under `tests/` and `src/probe/mcp-peer.ts` are explicitly controlled/synthetic.
Never describe their standalone output as an installed-agent recording. The committed MCP
recording is real Codex transport against the controlled peer, not a real third-party MCP service.

Real execution requires `scripts/probe-protocols.ps1 -Live`. Default tests use only controlled peers.
Never archive raw stderr, credentials or user configuration contents.
