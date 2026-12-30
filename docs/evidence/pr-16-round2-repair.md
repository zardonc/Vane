# PR #16 second follow-up repair

Baseline: `c80bed6baa52d3bd64be6c7d93fb63adf3fafb28ce396dad1a459b2154593a13`.
Repair code/tests: `7a12b8fd9f1ec3b4468490cba029962e09cc4332c2e377ff6efc7232f05986f3`.
The unrelated local `AGENTS.md` edit is preserved and excluded from the repair.

## Reported findings

| Finding | Repair and boundary |
| --- | --- |
| Knowledge search omitted applicability scope | Knowledge and Context share scope inputs and trimming. Search appends repeated paths/tools and an optional error through URLSearchParams in both default and inspect modes. Real UI/daemon regression verifies scoped approved pitfall recall and source-change exclusion. |
| Release plus recovery persistence failure | Persist starting before child release; persist running only after release succeeds. On failure, attempt termination, fence unknown in memory, attempt recovery persistence and return the original operation error. A failed recovery write cannot guarantee durable unknown; the retained starting checkpoint requires reconciliation. No stopped/takeover safety is inferred. |
| Named ClassExpression rejected as unbound | Bind the expression's own name inside a new lexical scope. The outer same-name reference remains uncovered. Coverage policy for unsupported execution dependencies is preserved. |
| Large route dependency bags and remaining server responsibilities | Compose Task, Runner, proposal and project handlers once with a common typed HTTP context and grouped services/access. UiConnections owns WebSocket authentication, heartbeats and cleanup. Task/proposal actions use one dispatch switch each. Static handler indentation and AST traversal formatting are expanded. |
| Test-only historical batch exception strings | Replace raw exception strings with fixed legacy failure categories; historical producer remains confined to tests. |

The separate knowledge-factory immutable helper respects its dependency boundary.
The absent full workspaces lifecycle and pending_review_changes compatibility
retain their documented phase allowances. Prior hard findings and five Spec
defects remain repaired; earlier evidence is preserved in
[the first follow-up repair](pr-16-followup-repair.md).

## Regression evidence

The native regression uses a real suspended Windows child, terminates that exact
process through its OS handle, then causes the recovery checkpoint to fail through
a real pre-existing .next file. The buggy implementation leaves running on disk;
the repair preserves an unreleased checkpoint and the original OS release error,
keeps stopped/takeover false and never executes the child instruction.

The AST regression first rejects a closed named class expression, then passes
with its inner name bound and keeps an outer same-name input unknown. The search
regression first fails against the old workbench bundle because scope inputs are
absent. After rebuilding, it checks encoded paths containing spaces and ampersands,
repeated tools, error trimming, both modes, and fresh/stale source behavior.

Initial targeted red/green receipts are in ignored target/pr-16-round2:
native-double-red/green.log, class-red/green.log and search-red-exact/green.log.
The class green suite passed all 28 cases. The initial scope UI/daemon test passed.
Later full validation covers the final route refactor as well.

## Final validation

- Windows `cargo test --locked -p vane-mcp`: 30 passed (1 release regression,
  9 locks, 20 runtime); no native failures or skips.
- Rust format check, Windows all-target Clippy and aarch64-apple-darwin
  all-target Clippy with warnings denied passed. macOS checking is static only.
- TypeScript build, lint and shared UI bundle passed. The existing large-chunk
  bundle warning is non-fatal; bundle-size acceptance is not claimed.
- `pnpm exec vitest run --maxWorkers=2`: 332 passed, 2 skipped; 31 files
  passed, 1 skipped; exit 0 in 380.68 seconds. T07 measured 371.446 ms with
  the unchanged 5,000-document workload and 1,000 ms threshold.
- The full run covers the final code/test tree at `7a12b8f`, including the route
  and WebSocket refactor. No apps/packages/crates delta exists after that commit.
- Fresh independent Standards source review of c80bed6..7a12b8f found no
  confirmed documented violations or actionable new Fowler heuristics. Route
  responsibilities, phase allowances and factory dependency boundaries hold.
- Fresh independent Spec source review of c80bed6..7a12b8f against exact
  #24/#25/#27 bodies found no confirmed missing/partial requirements, unasked
  behavior or implemented-but-wrong findings. Scope forwarding, class binding,
  native checkpoint ordering and routing/WS behavior were traced in source.
  Uncertain durable starting under storage failure still requires reconciliation.

Both reviewers used separate fresh contexts and made no changes or dynamic
checks. Their bounded conclusions are independent of parent-owned test results;
they do not establish general JavaScript coverage or complete spec acceptance.
The publication commit adds only this evidence document to the tested code tree.

Selected Cargo: C:/Users/inthe/.rustup/toolchains/1.99.1-x86_64-pc-windows-msvc/bin/cargo.exe.
Windows native binary SHA-256:
`0FF9D22E6EC674502C060918A7421A0B9F7BFBB9E5ED7A32F22B51DBB05D364F`.
Existing target and shared build cache were preserved; MSVC was initialized.

The current full suite uses `pnpm exec vitest run --maxWorkers=2`, following the
shared UI bundle, without a literal argument separator. An initial native filter
with --exact selected zero tests and is not red evidence. An initial pnpm wrapper
forwarded a literal separator and ignored the intended test filter; that owned
run was stopped and its mixed/incomplete log is excluded from validation.
Its log is retained alongside the exact targeted red and final complete receipts.
Earlier historical cleanup/stop failures retain their unestablished causes.
No cleanup assertions, test deadlines or the T07 workload/threshold were weakened.

## Remaining gates

Real macOS execution, default-concurrency acceptance and human #26 T02 remain
outside this bounded repair. Production code_write, R11 and R14 remain disabled.
Local validation does not establish hosted CI success or complete spec #17
acceptance. PR #16 remains a draft and is not merged; platform/human issues stay open.
