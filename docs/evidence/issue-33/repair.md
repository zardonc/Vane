# Measurement identity repair and retained validation

The pre-repair default collection executed commit
`6e0e042f93e49b65e87ae2e1f96bdc7ff6ba8b00bbd60792a42492c6c5dcc59b`.
It collected 508 tests: 503 passed, three failed, two skipped; command exit 1.
Native tests collected/passed 37 with no failures/skips; compilation, typecheck,
lint, Clippy, formatting, UI bundle and diff checks exited 0.

The failures were the daemon acceptance case `execution receipt coverage handles
excluded inputs without retaining false freshness` (`DAEMON_UNAVAILABLE`) and
the native contract cases `Codex ignores unknown requests with missing params
before decoding them` and `acp selects HTTP MCP only with advertised support
and otherwise uses the thin bridge` (`cleanup_timeout`). The coordinating parent
owns their platform diagnosis. This failed report is not a passing gate.

All six fresh measurement records completed their synthetic/Replay workflows.
They remain pre-repair pilot evidence: PID-only retirement/root caching could
misclassify a later provider if Windows reused its PID. No full-lifetime CPU,
memory, speedup, real Agent quality or human acceptance follows from those runs.
The sealed report, receipts, logs and explicit limitations remain ignored under
`target/issue-33/pre-pid-reuse-repair/`; original interrupted attempts are retained.

The repair tracks each barrier peer separately and binds its complete execution
revision (workspace, owner incarnation, run, epoch, turn and requirement revision)
to its observed native PID/birth. Retiring that identity cannot suppress a later
execution or native birth; duplicates cannot add CPU/memory twice. Missing birth
still makes accounting incomplete. A deterministic public record-boundary
regression covers same-PID/different-birth, each execution field, duplicate roots,
disjoint descendant accounting and unknown metrics. It does not force OS reuse.

Record/kit tests pass 7/7 after the repair. The repaired real measurement workflows
and final default collection remain pending the coordinating parent's heavy-run
slot and platform repair integration. The changed-source receipt must record
that gap; the old full report must never be resealed as this repaired source.
No native stop/admission/lease/CAS code or 2.5-second inventory/5-second cleanup
limit changed. T02/H4b human decisions and issues #26/#33/#17 remain pending/open.
