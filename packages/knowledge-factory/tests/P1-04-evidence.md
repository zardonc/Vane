# P1-04 / zardonc/Vane #5 implementation receipt

Date: 2026-12-25. Branch: `t3/knowledge-freshness-graph-batches`.
Prepared worktree was clean and HEAD exactly matched the parent integration tip:
`69e8b8fcdb7911423e360122c9f27239fa7b27af375a3c70b3cf455d9cd702c5`.
Read AGENTS.md, all docs/agents guidance, GLOSSARY, ADR-0001/0002, phase-1 plan,
#1/#5/#10 via gh, existing parser/store/source/search code, READMEs and P1-02/03
evidence. #10 was read only for future base_sha256 compatibility; no Librarian,
gateway, orchestrator or UI implementation. No children/delegates were launched.

Applied `C:/Users/inthe/.agents/skills/tdd/SKILL.md`, `tests.md` and `mocking.md`.
The user had already approved public anchor/freshness/write-batch and readonly
GraphQueryPort seams with real temp files/SQLite and reuse within that scope.
Tests import package-entry APIs only. Controlled partial-write/rollback failures
are injected at the explicit public filesystem writer boundary and operate on
real disposable files; internal collaborators, private DB state and clocks are
not mocked. No repeated test approval was requested.

## Observed vertical red-green evidence

Each slice's red was captured before implementing that slice. The first slices
used the full package suite; later targeted cases used the same public seam.

| Slice | Observed red | Observed green |
| --- | --- | --- |
| Inclusive content anchor / relocation / reopen | `directoryAnchorSource is not a function` | 21/21 package tests |
| Readonly graph / stale / cycles / five-hop cutoff | `openGraphQueryPort is not a function` | 22/22 |
| Explicit scoped write batch / updating | `directoryKnowledgeWriter is not a function` | 23/23 |
| Actual partial write failure / byte-exact restore | First source remained replacement instead of original | 24/24 |
| T07 complete real incremental path | **1093.708 ms**, exceeds 1000 | **784.779 ms**, 25/25 after changed-only YAML parsing |
| Base conflict source/cache consistency | Cached concept still old instead of concurrent file | Targeted 4/4 |
| Uppercase SHA / new subset commits | Expected committed, received conflict | Targeted 2/2 |
| Windows stream/device aliases | Expected bounded writer rejection, no error | Targeted 3/3 with containment tests |
| Actual hard-link alias | Expected writer rejection, no error | Same targeted 3/3 |
| Earlier document changes during later write | Expected rolled_back, received committed | Targeted 4/4 with rollback/conflict |
| Staging junction into authoritative pack | Expected external-cache rejection, no error | Targeted 1/1 |
| ADR-0002 optional deadline | Expired anchored document fresh instead of stale | Targeted 1/1 |
| Omitted JS caller base_sha256 | Expected explicit-input rejection, commit accepted | Final package 39/39 |

Additional approved-seam regressions cover missing baseline/source unknown,
equal-content cached-position/lowest-line selection with limitations, independent
UTF-8 multiline SHA literal and CRLF normalization, path escapes, real junctions,
invalid YAML/hash/scope/duplicate prevalidation, untargeted Markdown immunity,
new-file removal on rollback, recovery-required original evidence, cross-connection
and reopened locks, actual two-pack case-sensitive graph identities, missing nodes,
graph budgets, and producer freshness fields remaining non-authoritative.

## Final validation

Final implementation verification commands all exited 0:

- `pnpm --filter @vane/knowledge-factory test`: **39/39**, 4 files.
- `pnpm test`: **139 passed, 1 skipped**, 12 passed files plus one skipped file.
- `pnpm run typecheck`, `pnpm run lint`, `pnpm run build`.
- `pnpm --filter @vane/knowledge-factory demo:freshness`.
- `git diff --check` and staged whitespace verification before commit.

The inherited skipped case is `packages/agent-gateway/tests/live-native.test.ts`,
the opt-in installed Codex test gated by `VANE_LIVE_AGENT_TEST=1`; it was not enabled.
All existing package/regression tests were preserved. Final corpus paths were real
temporary Markdown/source directories with a real SQLite WAL cache. Exactly 5,000
knowledge files were initially populated outside the incremental measurement.
The measured delta was one bilingual knowledge document plus a source anchor line
shift; `refresh()` included full directory discovery/read, hashing, changed parsing,
SQLite/FTS updates, source anchor validation and bounded freshness propagation.
Expected counts were updated=1, unchanged=4999, deleted=0, with fresh relocated lines
[3,3] and retrievable changed text. No fake timers, mock timing or omitted source path.

Final T07 timings: package **540.890 ms**, root **601.810 ms**.
Earlier genuine green runs were 538.841/668.949, 673.189/768.999 and
945.416/719.499 ms (package/root). The 1093.708 ms initial failure was not hidden.
Timings reflect this Windows host and simple documented bilingual corpus/delta;
they do not establish a universal filesystem or large-anchor latency bound.

## Demo and public handoff

`pnpm --filter @vane/knowledge-factory demo:freshness` accepts no project path;
it owns/removes only its temporary corpus/source/cache and makes zero live Agent
calls. The script asserts before printing its receipt:

- ok=true, temporaryDataOnly=true, liveAgentCalls=0.
- Relocation fresh at [3,3], Markdown unchanged; content mutation stale.
- Explicit batch updating, then committed.
- Graph IDs note,n1,n2,n3,n4,n5 and truncation notice max_hops=5.
- Controlled real partial-write failure rolled_back; originalsRestored=true,
  cacheConsistent=true.

Package exports and API docs: `src/index.ts`, `src/freshness/README.md`.
Implementation: `src/freshness/anchors.ts`, `index.ts`, `deadline.ts`, `writer.ts`,
`batches.ts`, `demo.ts`; readonly graph: `src/graph/index.ts`.
Minimal store/search integration adds derived metadata and explicit scope tables,
schema_version=2 and `hit.freshness`, keeping original source and file hashes.
No new dependency or lockfile change, no reverse import. Context7 supplied primary
better-sqlite3 v13.2.0 transaction/readonly documentation. Web Windows-path lookup
returned no content; actual Windows filesystem tests supplied behavior evidence.

Approved rules were documented in the glossary, phase-1 plan/API README and #5
body via gh --body-file, preserving the original goal/range/unchecked acceptance
and unrelated content. Source writes are limited to caller-supplied explicit batch
documents; automatic indexing/discovery remain readonly. No synced_hash or new
producer requirement. Existing optional stale_after follows ADR-0002.

## Guarantees, limits and integration

Batch commit validates/stages all caller documents before source writes, verifies
optimistic exact-byte hashes and final contents, applies only supplied document
cache rows, and serializes scope/metadata via SQLite immediate transactions.
Attempted originals are restored byte-exactly on in-process commit failure; new
files are removed. Recovery failure retains numbered originals/manifest, persisted
result and updating scope locks, explicitly returning recovery_required.
Equal anchor content candidates are deterministic but semantic identity is not
disambiguated. Source absence/invalid baseline is explicitly unknown; graph cutoff
limits what can be inferred beyond five hops.

No multi-file OS/power-loss atomicity, arbitrary-editor snapshot isolation,
different-cache writer coordination or automatic recovery/unlock is claimed.
Recovery-required evidence is supplied for later explicit recovery integration.
Readonly graph uses committed SQLite evidence; caller refreshes live sources.
User acceptance of the parent's integrated implementation remains pending.

Latest local integration tip was rechecked and merged into this branch before
handoff; when unchanged, Git reports Already up to date. Own branch committed and
worktree retained clean. No parent merge, push, PR, issue closure or workspace cleanup.
No unresolved product/factual direction or implementation blocker remains.
Windows sandbox helper was absent; authorized shell escalation was necessary.
