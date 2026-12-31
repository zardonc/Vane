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

Checkout explicitly selects the event's immutable PR head SHA and head
repository; push and workflow_dispatch use `github.sha` and `github.repository`.
It never selects a moving branch name. The workflow keeps the pull_request
event, read-only contents permission and explicitly disables persisted checkout
credentials. It adds no trusted PR event, elevated token or secret.

Before dependency setup, PowerShell records actual `git rev-parse HEAD` in
`target/issue-32/source.json`, together with requested source SHA, repository,
event SHA/name, PR base SHA and run identity/attempt. A mismatch fails the job.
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
