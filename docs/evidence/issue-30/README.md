# Issue #30: frozen artifacts, verified delivery and preservation

Implemented on 2026-12-30 from integration `feat/phase-1a-automated-development` at `e14022c642c72cfc38562bd8cf7c50bc03e47dbabe93429b72688d23438fbe24`. The exact containing commit, command exits/counts and log hashes are recorded in ignored `target/issue-30/receipt.json`. `source-hashes.json` binds 25 implementation/test files by tested byte hashes and canonical Git blob IDs. Integration tip is checked and merged before handoff; no push, PR operation or issue closure is performed.

## Public flow

`DeliveryService.freeze`, `verify`, `approve`, `markCleanup`, `recycle`, `get` and `close` use the existing Workspace payload and native reservation. `WorkspaceService.assertStopped`/`refreshStopped` bind a live reservation to the complete execution identity and native physical-stop proof; after restart the same permanent lock is reacquired before native reconciliation. No persisted idle flag or caller-supplied HTTP boolean grants permission. Workspace and Task updates use full-record CAS in the existing SQLite ledger; sidecars are synced before CAS and mismatches remain unresolved.

Management-only daemon routes are `POST /api/workspaces/:id/{freeze,verify,approve,cleanup,recycle}`. Existing `GET /api/workspaces/:id` returns the delivery snapshot. Worker/session credentials cannot invoke these routes. The workbench displays baseline/result/target, manifest digest, branch, command exit and pending reasons, with actions for frozen delivery and explicitly authorized recycle. Host verification policy must match the command, arguments, platform, native binary digest, implementation version and controlled-start/ownership/stop approval. HTTP cannot supply that policy.

Code Task completion now awaits verified delivery and manifest-bound approval. Ordinary Task review cannot approve a code artifact. The three-column handoff references immutable artifacts, target, command exit and approval identity. Tests exercise the approval mechanism; they do not record T02/H4b human phase acceptance.

## Safety and delivery

With the old writer confirmed stopped and Workspace occupation retained, freeze stages bytes outside the copy and seeds a private Git index from the baseline. Staged/unstaged/untracked files, binary bytes, deletion/rename and executable modes are included. Controlled configuration, `.git`, `.vane*` controls and ignored products are excluded without turning excluded tracked paths into implicit deletions. Manifest, binary patch and file hashes bind baseline/result/target, requirements, delivery contract and all execution identity fields. Source/index/disk drift, unsupported types/links/filters and capacity failures preserve files and operation evidence. Managed objects are pinned under `refs/vane/*`; automatic Git gc/maintenance and hooks are disabled. External diff/textconv cannot transform the patch. Intrinsic commit/tree/blob hashes and manifest tree mappings are checked, including when Git rejects corrupt object bytes itself.

Replay uses a private index against the selected target. An independent detached candidate is materialized and an authorized command runs through the real owned runtime. Candidate bytes and stop evidence are checked before publication. A short Git transaction verifies target/artifact/candidate refs and creates a unique absent `refs/heads/vane/*` branch; user checkout/index/refs are never overwritten. Apply success alone is insufficient. Failed or non-independent replay retains a baseline patch and remains pending. Only an explicit `baseline_patch` contract can accept that outcome; unknown validation starts cannot approve even that contract. Starting candidate intent precedes native launch, and unknown ownership retains Verify admission until physical reconciliation.

Protected drift checks include main tracked and untracked bytes/types/modes, index, Git configuration/control metadata, hooks, user refs and managed refs. Only this operation's declared ref changes are excluded and their exact object IDs are separately verified. Approval rechecks candidate bytes, full disk digest, directory identity/backlink, detached state, direct pins and native physical stop; post-command changes cannot reuse the old command receipt. This is cooperative detection, not an OS sandbox.

Seven days only marks `cleanup_pending`. Explicit recycle verifies current ownership, directory/root identities, detached Git backlinks, sidecar, artifact reachability, native process state and complete disk digest, including ignored files. Candidate checks include its own identity/backlink/stop proof. New changes, shared baselines, foreign/replaced directories, user-branch attachment and unknown ownership refuse deletion. Git unregister is verified before releasing occupation. Artifacts, internal pins, permanent reservation entities and exported user branches remain; no whole-repository prune runs. Unregister failures preserve the remaining scene for explicit reconciliation rather than claiming success.

## Verification

`issue30-final-resumed.log` passed **30/30**, eight files, zero failed/skipped, exit **0** (464.67 seconds). It includes the final staged-file, metadata, intrinsic-object and post-verification candidate regressions. Earlier 22/25-case passes are historical; `issue30-final-verified.log` was interrupted without a result and is not counted. Red/intermediate logs and failed fixtures remain in `target/issue-30/`.

| Final serial group/check | Passed | Exit | Log |
| --- | --- | --- | --- |
| Delivery (eight files) | 30/30 | 0 | `issue30-final-resumed.log` |
| Resources, dispatch, dynamic service, daemon dispatch (four files) | 15/15 | 0 | `dispatch-regressions-final.log` |
| Session, runtime, errors, native host, Workspace, daemon Workspace (six files) | 75/75 | 0 | `lifecycle-regressions-final.log` |
| Build, typecheck, lint, workbench production bundle | All passed | 0 | respective `*-final.log` |
| `git diff --check` | Passed | 0 | receipt |

Total: **120/120**, zero failed/skipped. Dispatch took 91.34 seconds; lifecycle took 83.46 seconds. Source byte hashes remained unchanged across the final runs. The UI bundle retains the usual warning for a minified chunk above 500 kB; no UI browser trial was performed.

The staged whitespace check then removed one trailing blank line from `delivery-fixture.ts`; no executable code changed. Its pre-check tested hash is retained as `testedSha256` alongside the final hash/blob ID. Build, typecheck and lint passed again after that formatting-only correction; the 120-case run was not duplicated.

The current-stage scenarios cover C4/T03/W01/W10/W11: exact bytes/modes, real owned processes, three actual SIGKILL checkpoints with SQLite/Git/FS reopening, concurrent freeze, stale identities/requirements/targets, tampering, candidate failure, branch collision, protected hooks/config/refs, unknown-stop refusal and safe recycle/preservation. Existing targeted lifecycle/dispatch/native-host tests are run separately, serially. Native stops remain five seconds and the native CIM limit remains 2.5 seconds. No full legacy or Rust native suite is run.

## Limits

The reused Windows `vane-mcp.exe` SHA256 is `5c7254eb83031f5ec587bdab1dd808de629ba5c1cca9b08ccc3caed9e1be7115`; the 37-test native evidence is historical at unchanged source, not a new native-suite execution. New tests run actual Windows locks, owned processes and daemon flows. Real Agent/model authentication, macOS and hosted CI remain unverified. Unknown/interrupted validation is preserved and never automatically replayed or promoted to verified. File scanning is conservatively bounded to 128 MiB per copy and 64 MiB per admitted file; unverified links/types/filter encodings preserve rather than silently omit content. External noncooperating writers are not prevented by OS permissions.

W04/W05/W07/W09, WIP capture, main-directory shortcut apply and whole-power-loss/VM guarantees remain deferred. T02/H4b human acceptance and later Phase 1A scope remain separate and unverified; #17/#26/#33 stay open.
