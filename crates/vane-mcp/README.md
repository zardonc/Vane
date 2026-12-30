# vane-mcp: minimal native locks (P1R-07)

The single `vane-mcp` executable supplies system primitives. TS retains runtime
state, queues and scheduling. This ticket adds `vane-mcp lock`; bridge/cold wake,
portable distribution, Job/process-group ownership and code-write permission
remain later phases. It does not launch an Agent or read credentials.

Build/test from the repository root with the pinned Rust toolchain:

```text
cargo build --locked -p vane-mcp
cargo test --locked -p vane-mcp
cargo clippy --locked -p vane-mcp --all-targets -- -D warnings
cargo fmt --all -- --check
```

The command line contains only `lock`. Requests and responses use bounded
newline-delimited JSON on stdin/stdout (16 KiB per request). Example:

```json
{"type":"acquire","operationId":"op-1","ownerIncarnation":"daemon-birth-1","deadline":1800000000000,"kind":"data_dir","path":"C:\\VaneData","mode":"exclusive"}
{"type":"release","operationId":"op-1","ownerIncarnation":"daemon-birth-1"}
```

`deadline` is an absolute Unix timestamp in milliseconds for acquisition, at
most five minutes ahead. The owner keeps stdin open while holding the lock.
Only one held/pending operation is allowed per helper instance. Repeated exact
acquire returns the same result; a different operation is rejected. `cancel`
uses the same identity and cancels a pending acquire; held locks require release.
EOF/helper death closes OS handles. A stale owner cannot cancel or release.
There are no raw requests, arguments, credentials or OS error strings in logs.

Responses: `waiting` (once), `acquired`, `released`, `canceled`, or `error` with
`operationId`, stable `code` and nullable `osCode`. Errors include deadline,
stale_owner, operation_active, permission_denied, not_found, unsupported,
alias_collision, path_replaced, lock_replaced, invalid_binding and io_error.
Only kernel contention is waiting; permissions/I/O never become busy or a
process-local/wx fallback. Shared mode is supported for Target readers; DataDir
requires exclusive mode, and readers/writers never upgrade locks in place.

Existing absolute paths are canonicalized first. NFC and conservative Windows
case folding form logical keys without changing the returned native spelling.
An existing logical key binds one physical identity; a different physical file
under the same key is rejected. A second key derived from volume/file ID on
Windows or device/inode on macOS excludes hard-link aliases and overlapping
DataDir/Target acquisitions on the same physical object. Target locks are
per exact target object, not recursive subtree locks. Callers must choose one
stable package/directory target for cooperating operations. Paths that do not
exist yet are rejected; reservation locks belong to the later Workspace work.

Persistent locks live in the same user's `%LOCALAPPDATA%/Vane/locks-v1` or
`~/Library/Application Support/Vane/locks-v1`, shared across DataDirs and desktop
sessions. These environment roots must be absolute and consistent for all
cooperating clients. Logical metadata is verified under a short kernel lock;
the physical lock spans the owner lifetime. Files are never deleted by age.
Windows handles deny delete-sharing and explicitly clear inheritance; Unix
descriptors use close-on-exec and private file permissions. Both lock paths and
target identity are revalidated on release/repeated acquire. Cooperative macOS
clients must preserve persistent lock paths; replacing a held file is an error,
not an authorized takeover. No guarantee against unrelated/noncooperative writers
or hostile filesystem/remote-share lock behavior is made.

Rust's pinned `File::try_lock`/`try_lock_shared` use Windows LockFileEx and macOS
flock. No second binary or native addon is introduced. Acquisition returns
`writerStopped: false` and `takeoverAllowed: false`: the host must reconcile
surviving Agents/services and prior sidecar state before admitting a new writer.
Kernel owner death proves lock release, never physical writer stoppage.

Evidence: nine real Windows multiprocess fixtures verify DataDir exclusion, hard-link shared
readers/writer exclusion, controlled release, cancellation, deadlines, NFC
collisions, permission errors, stale owners, owner death, EOF and rejection of
an oversized request without executing its tail. The same fixtures
are portable to macOS but were not run there in this environment. No linked
macOS machine is available. Issue #21 stays pending dual-platform acceptance;
this evidence does not satisfy the later Job/process-group/code-write gate.

Review follow-up: oversized records are drained as a whole; acquisition completed
after its deadline is dropped rather than admitted. Stale native permission
requests are denied and emitted as sanitized audit records by the TS drivers.
Native build/format/Clippy and the nine fixtures pass on Windows. Final TS
full-suite runs after #20 fixes had 198 passes, one opt-in skip and two failures:
the existing T07 1000 ms freshness threshold and stdio cleanup timeout. A serial
recheck retained both failures (T07 1126.340 ms); their cause is unresolved. The
earlier #20 full run passed 198 with one skip before its two review regressions
were added. Focused #20 review checks (65) and stale-permission checks (2) pass.

## Owned runtime engineering boundary (#27)

`vane-mcp runtime` provides controlled launch and identity-safe stop in this same
binary. Production code-write admission remains closed in the TS port. A Job or
process group does not provide an OS sandbox; `gitMetadataReadOnly` and
`codeWriteAuthorized` remain false.

The current workspace's known parent root owns `.meta/<workspace-leaf>.json`,
outside the executing leaf. This complete owner sidecar plus the stable physical
OS lock governs admission across record paths/DataDirs. `recordPath` retains a
compatibility copy of the same record; it is not a second admission authority.
Both copies use synchronized same-directory atomic replacement. On macOS the
replacement file receives `F_FULLFSYNC`, then rename and parent-directory fsync;
Windows uses write-through `MoveFileExW`, with a bounded 250 ms retry for access
or sharing conflicts. Each checkpoint uses an exclusive sibling scratch file;
failed writes remove only that attempt's scratch. Historical `.next` files are
preserved and cannot block new checkpoints. Durable records and sidecars still
govern reconciliation; scratch files never authorize release or takeover. No power-loss or
real macOS durability acceptance is claimed. Old global runtime-owner JSON files
are only read to preserve unresolved legacy ownership; new launches never write
that registry. An existing sidecar still requires daemon reconciliation even
after a confirmed stop. This command never grants takeover or cleanup.

Each sidecar retains the workspace's physical directory identity. Bounded
discovery scans the current known parent and the TS authority's `discoveryRoots`,
so a renamed/relocated directory cannot bypass its preserved owner record within
the registered inventory. Root/record read failures remain unknown. Callers must
include prior registered roots when relocating a workspace; this is not a global
filesystem search or automatic ownership migration.

`start` requires `executionIdentity` with all six execution fields; an omitted
identity, missing field or zero revision is rejected before process creation.
New durable records always retain that identity. Legacy records can retain a
missing identity for read-only recovery compatibility; they do not authorize dispatch.
Inspection/stop preserve previously observed member birth identities, including
escaped members. Unknown enumeration, identity changes or live services cannot
produce `writerStopped:true`. Release or stop errors retain the execution fence.
Release checkpoints `starting` before releasing the child and `running` only
after release succeeds. On failure it attempts termination and checkpoints
`unknown` with no stopped/takeover claim to the record and sidecar. If that
recovery write also fails, the original operation error is preserved and the
last durable checkpoint requires reconciliation; failed release cannot have
written `running`. Storage failures cannot guarantee a durable `unknown` state.
The macOS stop loop checkpoints identities first observed during grace polling;
failed stop checkpoints also merge the OS adapter's historical observations.

Explicit `discoveryRoots` are registered recovery roots with initialized `.meta`
inventories. A missing, linked or non-directory inventory fails before creating
new owner artifacts. An initialized empty inventory is valid; the implicit current
workspace parent may initialize its first inventory. The TS authority must include
prior registered roots and preserve expected workspace records. This boundary
does not reconstruct lost individual records or prove arbitrary root replacement
without the authority's corresponding identity/history evidence.

`cliGitDependencies` explicitly declares the selected CLI's `gitAdd`, `gitCommit`
and `indexLock` dependencies. Missing declarations report `cliCompatibility: unknown`;
a declared dependency reports `requires_git_metadata_write` and rejects
an `os_sandbox` request with `cli_staging_requires_cooperative`. A complete all-false
declaration reports `declared_no_git_metadata_write`. These are driver declarations,
not probes proving write protection; engineering cooperative launch remains the
only supported mode, including for a CLI with staging dependencies.

Runtime errors contain stable codes, a safe operationId when available and numeric
OS codes. Parser text, arguments, environment values and raw OS messages are never
copied into responses. Actual runtime JSON requests must not be added to logs.
