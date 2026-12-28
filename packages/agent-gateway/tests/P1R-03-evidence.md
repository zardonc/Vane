# P1R-03: capability and Session contracts

Spec #17, issue #20; public AgentDoctor, AgentDriver/Replay, RuntimeStore and
SessionManager contracts. ADR-0003 replaces the historical version/estimation
policies. Existing M0 recordings retain their original tool/version/platform
metadata; they are not proof of current platform acceptance.

- Doctor probes required commands/handshake and authentication regardless of
  version. A simulated 99.0.0 CLI passes without a configured support range.
- Workspace/owner incarnation and run/epoch/optional turn/requirement revision
  fence controls and persistent bindings. Stale feedback enters driver audit
  without changing occupancy, completion or permissions. Unsupported live
  steering requires deterministic caller handoff at a safe point.
- Reliable current occupancy (including zero) and the turn cap govern rotation.
  Compaction, lifetime/last-call usage and text estimates remain accounting.
  The turn cap is a fallback only when current occupancy is unavailable.
  Repeated delivery of an existing Run returns its persisted result without
  starting another Session. Task/Runner isolation and Librarian freshness remain.
- Synthetic Codex/ACP peers test HTTP capability negotiation and stdio fallback,
  unknown notifications, old native turns, optional resume, permissions and
  cancellation. Replay performs no external Agent request.
- Cumulative usage is stored as a snapshot, never summed on repeated events.
  Cache read/write metrics have separate values; absence is null/unknown.

Local validation: build, typecheck, lint, focused public contracts and full
Vitest suite. Synthetic protocol peers are not real model requests. Live Agent
tests remain opt-in; current macOS or provider-version acceptance is not claimed.
T05/C4 evidence here covers the driver side, S01 the statistics boundary;
downstream task/workspace orchestration is outside this ticket.

Full-suite first run: 197 passed, 1 skipped, 1 ACP cleanup_timeout under concurrency. The two native-resume tests passed in a focused rerun. The timeout cause remains unconfirmed; reduced-concurrency full verification follows.

Final implementation full-suite recheck: 198 passed, 1 opt-in skipped with maxWorkers=2. Standards review: zero findings. Spec review: two P2 findings (turn fallback precedence and stale cache visibility), corrected with public regressions in the follow-up commit.
