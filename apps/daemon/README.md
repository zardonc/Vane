# Vane daemon and shared workbench

`VANE_DATA_DIR` selects the private runtime directory. `VANE_NATIVE_BINARY`
must name the built single `vane-mcp` binary. Run `pnpm --filter @vane/daemon
start`; `--automatic` honors `explicit_shutdown` and never clears it. Explicit
launch clears that marker after obtaining the native lock. A concurrent CLI
starter attaches to the authenticated incumbent and never opens the ledger.

Build the shared UI with `pnpm --filter @vane/workbench-ui bundle`, then set
`VANE_UI_DIST` to `packages/workbench-ui/build`. The daemon serves that same
bundle on its loopback origin. Use the management credential from the restricted
`daemon.json` to connect; it stays in UI memory, never in a URL or storage.
The desktop package re-exports the same `Workbench` component.

The ledger is `workspace.db` (WAL/FULL, plus macOS fullfsync); derived knowledge
indices live under `cache/`, outside the project and mounted packs. Opening a
project runs read-only discovery and never executes its scripts. Mount packs
explicitly. Project source anchors use the bound project's physical directory.
Packs may explicitly bind an `anchorDirectory` for shared source anchors.
`GET /api/projects/:id/mounts` previews added/changed/removed pack files;
management confirms the reviewed hash with `POST` containing `packId` and
`sha256`. Confirmation lives outside the disposable index. A changed snapshot,
Git baseline or environment is excluded until reviewed again.

All HTTP/WS/MCP requests validate the exact loopback Host and optional Origin.
Management can open projects, inspect Doctor and mint scoped credentials only
for existing ledger Task/Run identities. Session credentials bind Project,
Task, Run, role, access mode and Workspace. They cannot approve or manage the
daemon. Approval execution belongs to the later ticket and currently reports
unavailable even to management. `/mcp` uses the SDK's stateless Streamable HTTP
transport; `bridge` supplies early stdio transport with `VANE_SESSION_TOKEN` in
the environment. Bridge/CLI output contains no management credentials.
Management posts observed host `streamableHttp`/`stdio` capability states to
`/api/mcp-transport`: prefer supported HTTP, otherwise supported stdio, and
report unavailable when neither has been established. Unknown is not support.

Management UI WebSockets, a tray lease, and active ledger Runs keep the daemon
alive. Broken UI connections are removed by ping/pong; clients reconnect and
reload project state. Without any of those leases, 15 minutes of inactivity
closes HTTP, caches and ledger before releasing the native lock. Tests may
select a shorter inactivity interval; the production default stays 15 minutes.

The current verified platform is Windows. The native macOS lock backend is
implemented, but real macOS multiprocess acceptance remains outstanding. A
native lock never proves an old Agent writer has stopped. This daemon serves
read-only project/context operations and admits no code-writing runner.

`POST /api/projects/:id/context` and MCP `preview_context` expose Tier 0–3.
Tier 0 is the server-owned role/access tool profile; Tier 1 sorts current stable
core rules and pinned concepts by layer/pack/concept and normalizes LF. Tier 2
has an independent budget for matching facts and pitfalls. Tier 3 contains the
goal, actual project cwd/Git HEAD, constraints, three-column handoff, exclusions
and receipt format. Pin cannot override freshness/lifecycle/mount exclusions;
Mute excludes a concept. The preview reports bytes and digests; Token and
provider/cache counters remain null/unknown. No final model-prefix guarantee
is made. Facts remain declared; the Run evidence contract names the fields
required by later R06 grading without treating isolated exit codes as proof.

Run `pnpm build` before starting the daemon or its real-client fixtures so
workspace package exports contain the current JavaScript. `pnpm test` builds
the same shared bundle used by desktop and tests the actual daemon with the
native binary from `target/debug`. The UI fixture uses `VANE_UI_BROWSER` when
set, installed Edge on Windows, or installed Playwright Chromium; it explicitly
skips when no browser is installed. It never substitutes a separate UI.
