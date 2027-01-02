# Issue #28: independent Workspace preparation

Implementation and Windows verification recorded on 2026-12-30. The worktree started at integration base `4bf3d9e99dea28dd6f974c782b901368841a40332f85fadc76da5984644f2ef0` and includes development-first policy commit `b6c3b32f6aa6dd8198dc888b924333a0b1ab5ecc21ef7a8e4f3e5f5342a26520`. The containing implementation commit and exact tested file hashes are recorded in the ignored `target/issue-28/receipt.json`.

## Public integration

- `WorkspacePort` and `WorkspaceService`: `prepare`, `reconcile`, `get`, `list`, `close`, with typed preparation, baseline, phase, ownership and Setup evidence records.
- `RuntimeStore`: `beginWorkspace`, `getWorkspace`, `listWorkspaces`, `casWorkspace`, `bindWorkspaceRun`. One `workspaces` table holds the full preparation record; CAS checks the prior operation, phase, epoch, incarnation and serialized payload/record. Existing immutable Run execution identities keep a Run bound to one Workspace. A Task can prepare multiple copies.
- `acquireEntityLock`: actual native OS target locks for permanent reservation entities and short GitCommon registration sections, using the existing `vane-mcp lock` protocol.
- Daemon management routes: `GET/POST /api/workspaces`, `GET /api/workspaces/:id`, `POST /api/workspaces/:id/reconcile`, `POST /api/workspaces/:id/ide`. `startDaemon` accepts trusted `authorizeSetup`, `workspaceRoots` and `openWorkspaceIde` callbacks/options. Session credentials cannot manage copies or approve their own Setup.
- Workbench: selected full local commit input, preparation action, actual copy cwd/baseline/phase/error, reconciliation and opening that cwd in the IDE.

`get` and `list` return durable snapshots. A persisted `ready` phase is preparation history, not a live execution permit. Consumers must call `reconcile`, validate current ownership/baseline and acquire the dispatch/runtime gates before writing; #29 supplies dispatch and resource queues. Reconciliation fences replaced/offline roots, directory identities, changed Git backlinks/HEAD and missing registrations. It does not reset or clean existing Agent changes in a ready copy.

## Preparation and safety

The durable sequence is intent, stable reservation occupation, detached no-checkout registration, materialization/configuration, authorized Setup if requested, then CAS ready. Git, filesystem scans, IPC and lock waits run outside SQLite transactions. Only `refs/vane/baselines/*` and `refs/vane/runs/*` are created; managed Git disables automatic gc/maintenance and hooks. Source files/index and user heads remain unchanged. The selected baseline must already be a local full commit SHA.

The external short root contains permanent `.meta/.reservations/*.lock` entities, ledger `.meta/workspaces/<id>.json`, and native explicit runtime records `.meta/runtime/<id>.json`. Native owner inventory remains at `.meta/<id>.json`; nested ledger files do not replace native inventory. Registered control roots remain discoverable by native runtime recovery. The leaf gets no synthetic marker before Git creates it. Unknown occupants and replacement/offline directories are preserved.

Only a clean ordinary local repository is writable in this stage. WIP/conflicts, non-Git/unborn, gitlinks/submodules, symlinks, LFS/filters/working-tree encoding and sparse trees explicitly downgrade. An existing linked worktree is observed as external/read-only without nesting another copy. Mutable dependencies/DB/cache/build/temp paths are independent, ignored configuration is copied only when explicitly selected, and main-repository mutable links/hardlinks are rejected. Active filter attributes are checked before status can invoke a clean filter.

Setup requires trusted approval matching command/arguments and exact platform/implementation-version controlled-start, ownership and physical-stop evidence. Missing evidence leaves `prepared`, never ready. Setup uses the existing native owned runtime, and natural exit is followed by verified whole-tree physical stop. Unknown effects remain preserved and never replay without matching verified idempotency authorization. Cancellation and close wait for the active operation and confirmed physical stop before releasing reservations. The preparation operation ID remains distinct from the native execution Run ID.

## Collected evidence

All logs are ignored under `target/issue-28/`; no CI, macOS or real Agent result is inferred from local fixtures.

| Command | Collected / passed / failed / excluded | Exit | Log |
| --- | --- | --- | --- | --- |
| `pnpm exec vitest run packages/orchestrator/tests/workspace.test.ts packages/orchestrator/tests/runtime.test.ts` | 26 / 26 / 0 / 0 | 0 | `git-fs-scenarios-verified.log` (78.39 s) |
| `pnpm exec vitest run packages/orchestrator/tests/workspace-downgrade.test.ts` | 5 / 5 / 0 / 0 | 0 | `downgrade-scenarios.log` (12.83 s) |
| `pnpm exec vitest run packages/orchestrator/tests/workspace-native.test.ts apps/daemon/src/workspace-routes.test.ts --fileParallelism=false` | 9 / 9 / 0 / 0 (8 native + 1 HTTP) | 0 | `grouped-native-http.log` (40.84 s) |
| `pnpm build` | Compilation | 0 | `build-verified.log` |
| `pnpm lint` | Static analysis | 0 | `lint-final.log` |
| `pnpm --filter @vane/workbench-ui bundle` | Production UI bundle | 0 | `bundle-final-group.log` |

The 40 passing tests cover W01 detached copies/older commits/binary/rename/deletion/source preservation, W02 separate-DataDir native reservation exclusion and external worktree observation, W06 durable intents/full-record stale CAS/restarts/replaced/offline entities/unknown Setup, and current W12 admission/independent mutable paths/Setup authorization/natural completion/descendant cancellation. Five restart cases actually SIGKILL a peer at intent, occupied, registered, materialized and ready, then reopen real SQLite and reconcile real Git/FS/native locks. The public HTTP case checks management/session authorization, actual copy cwd/baseline, IDE callback, restart and unresolved operations. This is current-stage preparation coverage; full W12 platform acceptance remains separate.

`native-fixtures/case-*/restart-evidence.json`, `native-fixtures/case-*/cancellation-evidence.json` and `http-fixtures/case-*/http-evidence.json` retain operation/owner/descendant birth identities, physical-stop results and actual copy paths. Failed native fixtures and earlier red logs remain available. Initial native failures exposed the Run/preparation ID mismatch; the final 9-case group supersedes them. The earlier 25-case pure run exposed an un-awaited Setup error; the final 26-case run includes that repair and the active-close regression. The earlier narrow native rerun executed two cases and excluded one by name; it is not counted as a full pass.

The reused Windows `vane-mcp.exe` SHA256 is `5c7254eb83031f5ec587bdab1dd808de629ba5c1cca9b08ccc3caed9e1be7115`. Native crate and runtime-platform source match previously verified head `27dab329945c12fe8cea0f148aad70c079a1183ee2dcc0c94ee82e578181aeb7`; the existing 37 native tests are historical evidence at that unchanged source, not new executions. This task separately ran the new real native Workspace cases, with unchanged R10 deadlines and explicit serialized heavy-run grants. `grouped-source-manifest.json` and `grouped-source.patch` bind the final group to the exact implementation and fixtures; `source-manifest.json` covers every committed task file.

## Outstanding acceptance

T02/R09/H4b require human acceptance and remain open under the authorized development-first policy. Real macOS controlled-start/ownership/physical-stop execution, real Agent/ACP execution and hosted CI were not run here. Setup without matching host evidence stays prepared. This change does not implement #29 dispatch/queues, #30 freeze/delivery, or authorize later WIP/main-directory write modes.
