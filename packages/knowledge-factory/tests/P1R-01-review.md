# Issue #18 review and corrections

Review base: `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`.
Reviewed implementation: `1c94fd98256f38028c0fd97bd1a539ed7a1b276909aa61a61e8c4836ec3ae29b`.
Two fresh, independent reviewers assessed Standards and Spec on 2026-12-27.
Corrections below were reproduced and verified locally through public APIs.

## Standards

1. **P2 — NFC-equivalent rename breaks refresh.** ADR-0003 requires native paths and
   protocol IDs to remain intact while NFC defines logical keys. Refresh left the old
   physical row occupying the replacement's logical identity. Fixed by removing the
   displaced physical row before insertion. Public refresh regression passes.
2. **P2 — Equivalent anchor extensions falsely conflict.** ADR-0003 permits equivalent
   fields to deduplicate. Legacy `sha256` versus `exactLfSha256`, including hexadecimal
   case differences, were compared as raw mappings. Known hash semantics now normalize
   for comparison while both original mappings stay intact. Two parser regressions pass.
3. **P2 — Replacement lookup misses equivalent identities.** Internal bundle maps now
   use logical NFC keys for lookup while public documents, chains and replacement map
   keys retain their original protocol spelling. Public bundle regression passes.
4. **P2 heuristic — Possible Shotgun Surgery in graph normalization.** Graph readers
   disagreed with index readers for the same NFD key. A shared logical-ID helper now
   applies in index, bundle and graph lookup/traversal. Public graph regression passes.

Standards: 4 original findings (3 documented-standard violations and 1 heuristic).
Worst original issue within this axis: NFC rename refresh failure. All reproduced
findings are corrected; preserved research EOF blank lines remain intentionally intact.

## Spec

1. **P2 — Changed content retains old review.** Requirement: “generated/verified
   与生命周期分开，内容变化不沿用旧核验。” The derived index now binds observed producer
   review events to exact source hashes and retires old events after source changes.
   Reopening/rebuilding derived metadata retains this observation. A new event may
   contribute producer-declared trust. Original metadata remains history, and no Vane
   execution or approval is inferred. Public refresh/search/reopen regression passes.
2. **P2 — NFC-equivalent rename breaks refresh.** Requirement: “逻辑知识键使用 NFC、保留
   OKF URI 大小写语义与相对/包根解析。” Corrected as described in Standards item 1.
3. **P2 — Replacement references bypass NFC matching.** The same logical-key requirement
   applies. Corrected as described in Standards item 3.

Spec: 3 original code findings. Worst original issue within this axis: old review reuse
on changed content. All reproduced findings are corrected. The two axes are reported
separately; their shared findings account for five distinct corrections.

## Validation and remaining acceptance

After corrections: 66 knowledge-factory tests passed, typecheck/lint/build passed.
A default repository rerun passed 166 tests with one existing live skip. The initial
full-run gateway `cleanup_inspection_failed` failure remains recorded, with its cause
unresolved; passing rerun establishes recovery on this host.

macOS has not been exercised. Issue #18's full cross-platform acceptance remains open.
No final fresh-reviewer recheck of the corrections or spec #17 completion is claimed.
Full local logs and red/green evidence remain under ignored `target/p1r18/`.
