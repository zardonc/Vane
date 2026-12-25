# ADR-0002: Driver protocol probe findings (P1-01)

- Status: Blocked pending user validation; not an accepted protocol decision.
- Date: 2026-12-25.
- Issue: zardonc/Vane #2, part of #1.
- Verified base: `de39d87bca4d85c73d501230745d0a84f40c3d99967eebebeae5e093c0452253`.
- Scope completed: read-only source and CLI availability checks.
- M0 acceptance: incomplete. No live protocol sessions, probe implementation,
  event recordings, or downstream implementation have been performed.

## Primary OKF source and verified fields

The upstream `open-knowledge-format/open-knowledge-format` repository's
`SPEC.md` identifies itself as version 0.3. The snapshot read through `gh api`
is pinned to commit `dfef2d1572aba0f9a1b7d305f6cf02836b62cce1` and Git blob
`0dc3f7aa0fc710e588ba918eb115935d41eb2943`.

Source: https://github.com/open-knowledge-format/open-knowledge-format/blob/dfef2d1572aba0f9a1b7d305f6cf02836b62cce1/SPEC.md

| Field | Verified source rule | Section |
| --- | --- | --- |
| `type` | Nonempty type identifies a concept; it is the only always-required key. Unknown types are accepted. | 3.2, 4.1 |
| Concept ID | Bundle-relative file path with `.md` removed. | 2 |
| `status` | Missing status defaults to `stable`; unknown status is not treated as stable. | 5.4 |
| `superseded_by` | Optional top-level replacement path, meaningful for deprecated concepts; resolves using path-field rules. | 5.4, 6.2 |
| `stale_after` | RFC 3339 date-time with offset or date-only (UTC day start); invalid values must not be treated as fresh. | 5, 5.5 |
| Paths | Case-sensitive URI references; leading `/` is bundle-root-relative, other paths are relative to the containing file. | 6 |

## Blocking implementation direction

The P1-02 plan prescribes Windows case-insensitive normalization. The pinned
OKF v0.3 source instead specifies case-sensitive paths. The plan also does not
state how relative path resolution precedes normalization of `superseded_by`.
Removing a leading slash before resolution would discard information needed
to distinguish bundle-root paths from file-relative paths.

For example, from `metrics/old.md`, `superseded_by: replacement.md` resolves
to `metrics/replacement`, whereas `/replacement.md` resolves to `replacement`.
`Metrics/Revenue.md` and `metrics/revenue.md` have different protocol identities,
even if the host filesystem cannot store both.

Dependent work stopped on discovery of this conflict. No choice between the
following alternatives has been made:

1. Preserve OKF case-sensitive identity and both resolution forms; keep Windows
   filesystem lookup/collision handling separate. Update the plan accordingly.
2. Explicitly adopt a Vane-specific case-insensitive profile, document its
   interoperability limitations, and define relative-path handling.

Question for the parent to ask the user: **Should Vane preserve strict OKF v0.3
case-sensitive identities and resolve both path forms before normalization,
updating P1-02, or adopt an explicitly documented Windows-specific profile?**

## Local CLI observations (help only)

| CLI | Observed version / capability | Evidence command |
| --- | --- | --- |
| Codex | `codex-cli 0.177.4`; app-server help advertises stdio and protocol binding/schema generation. | `codex --version`; `codex app-server --help` |
| agy | `1.6.4`; `acp` subcommand advertises an ACP stdio JSON-RPC server. | `agy --version`; `agy --help`; `agy acp --help` |

The resolved agy executable is `C:\Users\inthe\.gemini\bin\agy.exe`.
Codex resolves through launchers under
`C:\Program Files\nodejs\pnpm-global\bin`. Version/help output establishes
availability, not successful authentication, handshake, or event support.

| Required finding | Verification state |
| --- | --- |
| Codex JSON-RPC initialize/initialized handshake | Not attempted; blocked before live probes. |
| Codex thread/turn lifecycle and token/context fields | Not measured; no mapping claimed. |
| Codex session-level MCP injection | Not measured; neither support nor a fallback has been selected. |
| agy ACP initialize/session lifecycle/event fields | Not attempted; help advertises support, handshake unverified. |

No agent was substituted. No model call, global configuration edit, credential
inspection, or global MCP registration was performed.

## Required probe seam validation

The required TDD skill at `C:/Users/inthe/.agents/skills/tdd/SKILL.md` states:
"No test is written at an unconfirmed seam."
Before tests or implementation, the parent must obtain user confirmation of
the public interfaces to test. Proposed seams (not yet accepted):

| Proposed public seam | Catches | Does not establish |
| --- | --- | --- |
| Bounded probe CLI against controlled JSON-RPC stdio peers | Framing, request correlation, timeouts, malformed/oversized messages, child exit cleanup. | Real installed agent behavior. |
| Sanitized recording output | Preservation of protocol structure with removal of sensitive values. | Provider support or authentication success. |
| Opt-in live probe against the exact installed CLI | Real handshake and requested lifecycle/MCP observations. | Cross-version compatibility or full production driver behavior. |

Question for the parent to ask the user: **Are these probe/test seams approved
for P1-01 after the OKF direction is resolved?**

## Reproduction and retained evidence

The external research directory is
`C:\Users\inthe\AppData\Local\Temp\vane-p1-01-research-20261225`.
Its `okf-SPEC.md` is the UTF-8 decoded GitHub contents response; SHA-256:
`a1fcc51be23fce5c1e4e198f0a71af6046a5286503959caa4009311f74fac3f1`.
This temporary evidence may be removed by normal temp cleanup; the pinned
repository commit/blob remain the reproducible source.

Read-only reproduction commands:

```powershell
gh issue view 2 --repo zardonc/Vane --json number,title,body,labels,comments
gh api 'repos/open-knowledge-format/open-knowledge-format/contents/SPEC.md?ref=dfef2d1572aba0f9a1b7d305f6cf02836b62cce1'
codex --version
codex app-server --help
agy --version
agy --help
agy acp --help
```

The source API returns base64 content. Decode it as UTF-8 before checking
sections 2, 3.2, 4.1, 5.4, 5.5, 6, and 6.2.
No global config or authentication file is needed for these checks.

Before handoff, `git merge --ff-only feat/phase-1-foundation` reported
`Already up to date.` The local integration tip remains the verified base;
`git ls-remote origin refs/heads/feat/phase-1-foundation` returned no remote
branch. No parent branch was changed.

No tests were written or run because the TDD test seams require validation.
The fixture directory contains no fabricated protocol samples. Completion of
M0 requires the user decision, confirmed seams, actual bounded probes and
recordings, and another stage validation pause before #3 or #6 work.
