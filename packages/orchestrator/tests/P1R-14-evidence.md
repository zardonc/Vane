# P1R-14 implementation evidence

Date: 2026-12-30. Issue: zardonc/Vane #31. The implementation revision is the
commit containing this receipt. Starting main was verified as
`4bf3d9e99dea28dd6f974c782b901368841a40332f85fadc76da5984644f2ef0`.
Integration policy tip `b6c3b32f6aa6dd8198dc888b924333a0b1ab5ecc21ef7a8e4f3e5f5342a26520`
was merged by fast-forward and verified before committing. Engineering follows
`docs/plans/phase-1a-development-and-validation.md`; T02/R09/H4b human acceptance
remains pending. Existing authorization, physical-stop, identity, artifact,
target and knowledge approval gates remain in force.

## Public behavior

- `RunbookService.create/list/require/execute/resume/stop/candidate/review/close/settle`
  expands a static graph into independent external Task/Session directories.
  Two or three blind proposal writers feed synthesis and independent reviews.
  The parent never dispatches or reserves a Runner slot. Frozen dependencies
  bind execution identity, directory identity and content digest, checked both
  before and after execution and at human review.
- `ReviewLoopStep.evaluate` and `parseStructuredVerdict` implement
  `structured_gate`: unanimous first-round pass ends early; malformed verdicts
  require revision; two unsuccessful rounds yield
  `arbitration_required/in_review`. Internal steps request no human approval.
  Final review uses revision/artifact CAS; candidate knowledge proposals use
  the existing R08 human approval and target checks.
- `TaskService.waitForSettlement/closeForArtifact` require settled receipts and
  closed physical ownership. Pending cancellation wakes settlement observers.
  Task completion metadata marks review children as `structured_gate`.
- `ProposalService.proposeReplacement/listReplacements/requireReplacement/approveReplacement`
  implements Librarian-only same-package replacement pairs. Approval and both
  backups persist before writing; each item recovers as old/new/conflict.
  New content precedes old-card `deprecated + superseded_by`. Different proposals
  remain alternatives, single-member approval is blocked, and unfinished batches
  remain `updating` and excluded from default knowledge context. Index recovery
  retries unfinished items. Cyclic, broken, invalid and overlong replacement
  chains cannot claim freshness; traversal is bounded to five hops.
- Daemon routes: `GET/POST /api/runbooks`, `GET /api/runbooks/:id`, and
  `POST /api/runbooks/:id/{dispatch,resume,stop,review,proposals}`;
  `GET/POST /api/projects/:id/replacements`, `GET /api/replacements/:id`,
  `POST /api/replacements/:id/approve`. Runbook control and replacement approval
  require management credentials; proposal creation retains scoped identity checks.
  ACP registration uses the existing Runner API and tolerant ACP driver.
  Negotiated HTTP sends the authenticated MCP header; stdio receives the scoped
  bridge environment. No Agent version upper bound was added.

## Final-source automated checks

Run from this worktree root:

```powershell
pnpm exec vitest run packages/orchestrator/tests/runbook.test.ts packages/orchestrator/tests/replacement-batches.test.ts packages/knowledge-factory/tests/replacement-chains.test.ts apps/daemon/src/replacement-index.test.ts packages/orchestrator/tests/task-errors.test.ts packages/orchestrator/tests/proposals-review.test.ts packages/knowledge-factory/tests/okf.test.ts packages/agent-gateway/tests/replay-offline.test.ts
pnpm build
pnpm lint
git diff --check
```

Result: **57 passed, 8 files, zero skipped**, 11.70 seconds. Build, lint and diff
checks passed. Logs are retained in ignored `target/issue-31-evidence/`:
`targeted-regressions-commit.log`, `build-commit.log`, `lint-commit.log`.
`final-tested-source.json` captures SHA256 values for the 18 implementation/test
files before adding this receipt; manifest SHA256 is
`c299bd4c7864075f5b50dd6e66ff2a54410e417bd401ecbf0435e0c3d20d91bd`.
Regression log SHA256:
`724d457fd5770a071030b72dc7f490b16e68da9896c9ae3497a89cce7e54b3f5`.

Coverage includes Replay T05 handoff, T12 blind expansion and early exit,
nonconvergence/malformed verdicts, single-slot operation without parent
reservation, lost receipts, durable Step restart, cancellation, frozen-artifact
tampering and stale review; C4 artifact/identity/target/approval checks; S06
alternatives, rejection, interrupted pair recovery, external old/new edits,
index retry, lock loss and replacement-chain safety. TDD red receipts are
`red.log` (19 failures) and `red-recovery.log` (4 failures, 27 passes, one error);
subsequent green receipts and the pending-cancellation regression are retained.

## Synthetic ACP protocol integration

These tests launch the actual ACP stdio adapter and actual authenticated
daemon MCP HTTP or stdio bridge against a deterministic peer. They do not call
a vendor model. Each passing workflow checks seven independent Task/Sessions,
MCP auth/scope and forged-project rejection, frozen outputs, R08 knowledge
approval and daemon reopen. Native binary was separately hashed:
`C:\Users\inthe\IdeaProjects\Vane\target\debug\vane-mcp.exe`, SHA256
`5c7254eb83031f5ec587bdab1dd808de629ba5c1cca9b08ccc3caed9e1be7115`.
No native source or timeout changes were made.

```powershell
$env:VANE_TEST_NATIVE_BINARY='C:\Users\inthe\IdeaProjects\Vane\target\debug\vane-mcp.exe'
pnpm exec vitest run apps/daemon/src/runbook-integration.test.ts
pnpm exec vitest run apps/daemon/src/runbook-integration.test.ts -t 'synthetic ACP stdio'
```

The authorized two-case run collected two tests: **HTTP passed; stdio failed
with the existing 5-second `cleanup_timeout`**, total 65.32 seconds.
`acp-workflow-final.log` SHA256:
`053a04f9cea0ad6c9d0aa43b67a19a04df94963f4e188bdedb04802d6182c8a7`.
The separately authorized stdio diagnostic selected one case: **1 passed,
HTTP unselected/reported skipped**, total 15.14 seconds, test 12.78 seconds.
`acp-stdio-diagnostic.log` SHA256:
`296de7846d5114d269627fd679040421a379d5a75bfa435e922a235ecc5a7168`.
Safe temporary lifecycle diagnostics did not reproduce the failure and were
removed before committing. No root cause or transport fix is claimed.

The HTTP run preceded the final conservative replacement-freshness change.
The stdio diagnostic preceded the final completion metadata/assertion change.
`stdio-tested-source/` retains the diagnostic sources with that later metadata
delta reversed from the recorded edit; `stdio-tested-source.json` SHA256 is
`d8b92380408884f985f164e3bbb7b70fda7d847986f484dceb0b9fc6f9312528`.
Final source received the 57-test/build/lint checks above; native integration
was not rerun after those changes, per the coordinator's explicit restriction.
Earlier restricted startup (`NATIVE_LOCK_permission_denied`) and corrected
response-shape/loader failures remain separate diagnosis logs.

## Remaining validation

Real installed/authenticated external ACP Agent compatibility is **unverified**;
Replay and the deterministic ACP peer establish different boundaries. Codex was
discoverable, but no authenticated vendor ACP smoke was performed. Intermittent
stdio cleanup remains unresolved. No macOS runtime, full integrated legacy suite,
T02/R09/H4b human acceptance or real model convergence claim is made. The parent
integrator owns comprehensive final-tree verification and subsequent human validation.
