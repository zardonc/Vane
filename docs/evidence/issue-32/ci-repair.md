# CI checkout repair

Repair baseline: `a3fcea177df7cee655ad7efc77fd0122c214777b80b96d2fe9d509c865b00ee9`
on `feat/phase-1a-automated-development`, verified against this managed worktree.

## Failure and scope

The parent validation reported PR #34 run `52887875942` failing on Windows
and macOS at `actions/checkout@v4`: Git exited 128 while fetching ephemeral
merge SHA `9a43e08fefbec3d9d0989039c21ae8207632b013606e54151ae83673dd5da662`
with `couldn't find remote ref`. The first macOS attempt was cancelled for
runner capacity; its retry acquired a runner and hit the same checkout failure.
Neither platform reached tests. Rerunning that old event repeats its stale
payload; a fresh run of the repaired workflow is required. These failure
details come from the parent investigation, not a new remote log query here.

## Source identity

The bootstrap selects the event's immutable PR head SHA and head repository;
push and workflow_dispatch use `github.sha` and `github.repository`.
The action fetches full history using the event's qualified source ref, then
PowerShell detaches at the immutable SHA before any dependencies or tests.
The mutable ref supplies objects only; it never substitutes its current tip
for the requested commit. The workflow keeps the pull_request
event, read-only contents permission and explicitly disables persisted checkout
credentials. It adds no trusted PR event, elevated token or secret.

Before dependency setup, PowerShell records actual `git rev-parse HEAD` in
`target/issue-32/source.json`, together with requested source SHA, repository,
event SHA/name, PR base SHA and run identity/attempt. It additionally records
fetch ref, actual origin URL and object format. Repository, SHA256 format,
requested commit availability, exact HEAD and detached state are required;
any mismatch fails the job.
The artifact name uses the recorded actual SHA; before that output exists it
falls back to the requested head/event source SHA. Such a fallback label alone
does not prove checkout succeeded. The existing collector already records
actual HEAD in receipt `commit` and `sourceBefore.head`/`sourceAfter.head`.
The source record is archived even if subsequent bootstrap or tests fail;
its presence does not establish a passing receipt or collected tests.

PR evidence is **head-only**: `github.sha` may identify a different synthetic
merge commit. Passing head tests do not prove compatibility with the latest
PR base. The integration branch includes main at the documented development
baseline; final readiness must still compare the actual tested head and current
base, and separately validate any resulting integration changes. A new base
or new head requires appropriate fresh evidence.

The action versions, platform matrix (`windows-2025`, `macos-15`), toolchain,
default collector/test commands, native test/cleanup timeouts and unconditional
artifact upload with `if-no-files-found: error` remain unchanged.

## Validation and pending evidence

Lightweight validation parses the workflow with the existing YAML package,
checks event/source/provenance wiring, and parses the embedded PowerShell
script without running build or native tests. `git diff --check` checks the
patch. These checks passed locally with Node `26.13.1`, existing YAML `2.9.1`
and the PowerShell language parser. The temporary validation script also
compared unchanged steps and job settings against the repair baseline.
`actionlint` was unavailable; parsing and wiring checks do not execute GitHub's
expression engine. No additional implementation-mirroring tests are added.

Remote Windows/macOS results for the repaired source remain pending. This
patch is committed locally without pushing, modifying PRs or closing issues.
No hosted test success, latest-base compatibility, clean VM, authenticated
Agent or T02/H4b human acceptance is claimed.

Reference: the official [actions/checkout v4 README](https://github.com/actions/checkout/blob/v4/README.md)
documents `ref`, `repository`, `persist-credentials` and PR head checkout.

## SHA256 compatibility follow-up

Follow-up baseline: `bb60416199968ae0258e83a92789c8a1750be27c86492de238aabfc8378db827`.
The preceding immutable-source fix was integrated and pushed, but Windows push
run `163769312101`, Windows PR run `163769298738`, macOS PR run
`163769299216` and macOS push job `163769311792` still failed checkout before
tests. Retained parent logs are
`target/phase1a-continuation/ci-<run-id>.log` in the primary checkout. All four
logs were inspected locally: fetch constructed wildcard heads/tags refspecs
whose branch name was the full 64-hex baseline SHA, then exited 1 on retries.
Hashes of these retained logs are in the ignored local compatibility receipt;
no new hosted result query was made.
This is distinct from the earlier stale ephemeral merge-ref failure above.

Official checkout v4 [input handling](https://github.com/actions/checkout/blob/v4/src/input-helper.ts)
recognizes explicit SHA inputs only with a 40-hex regular expression. Its
[ref handling](https://github.com/actions/checkout/blob/v4/src/ref-helper.ts)
therefore treats a 64-hex input as an unqualified branch/tag. With
`fetch-depth: 0`, it fetches all heads/tags and selects the supplied qualified
branch or tag. Its [Git manager](https://github.com/actions/checkout/blob/v4/src/git-command-manager.ts)
initializes with plain `git init`. Git's [init documentation](https://git-scm.com/docs/git-init)
and [environment documentation](https://git-scm.com/docs/git#Documentation/git.txt-GITDEFAULTHASH)
state that new repositories default to SHA1, `GIT_DEFAULT_HASH` overrides this,
and SHA1/SHA256 repositories cannot interoperate. Merely changing the ref or
fetch depth would leave the runner's object format unresolved.

The action now receives `GIT_DEFAULT_HASH: sha256`, full-history depth zero
and a qualified PR head branch ref (or `github.ref` for push/dispatch).
PR repository/ref values enter structured action inputs and environment
variables only, never shell interpolation. A qualified branch also avoids
mistaking a branch named with 40 hex characters for a commit. PowerShell
checks the expected 64-hex SHA, actual SHA256 format and actual origin against
the event's requested repository, requires the expected commit object, then
uses `git checkout --force --detach` and verifies HEAD. The action still
removes its temporary credentials before subsequent steps; no custom
authentication, persistent token, elevated permissions or trusted PR event
was introduced. The final detached state is documented by Git's
[checkout manual](https://git-scm.com/docs/git-checkout).

If the source ref advances normally, full history can contain the older event
commit and that exact commit is tested. If the ref is deleted, rewritten so
the expected commit is absent, or the server cannot provide the source,
bootstrap fails; it never silently tests the newer tip. There is no remote
server availability guarantee. Evidence remains head-only, not proof of
compatibility with the latest base. `source.json` and artifact SHA outputs
describe actual detached source; a fallback artifact label does not prove
successful bootstrap or passing tests.

Local follow-up validation used existing YAML 2.9.1 and the PowerShell parser,
plus Git 2.56.1.windows.1 in small isolated SHA256 fixtures. The exact embedded
pin/record script passed moved-ref/older-event selection, detached HEAD and
actual source/provenance checks, and push/dispatch event fallback checks.
It rejected an absent commit, a fresh fetch after an orphan ref rewrite,
wrong repository URL, SHA1 repository and short SHA. The fixture reproduced
checkout's full-history heads/tags fetch and named-ref checkout, then exercised
the workflow's actual pin script. It used a local remote, not hosted
authentication or the action runtime. Receipts and scripts remain ignored
under this managed worktree's `target/ci-sha256/`.

YAML/static comparisons confirmed unchanged events, permissions, job settings,
platform matrix and every step after source bootstrap. PowerShell syntax and
`git diff --check` passed. No default suite, native suite or heavy process was
run for this CI-only repair; another child owns that validation. Actionlint
was unavailable. Windows/macOS hosted execution, action expression evaluation,
server fetch behavior and latest-base compatibility remain for parent
verification after integration and a fresh run. No hosted success is claimed.
