# Freshness, readonly graph and explicit write batches (P1-04 / #5)

Approved 2026-12-25. These APIs remain independent of Agents, the orchestrator and
Librarian. Source Markdown and producer fields remain authoritative; freshness,
relocated line offsets and relation propagation are derived external SQLite data.
Automatic discovery, indexing, reopening and source validation never write source
Markdown. Only `commitWriteBatch` writes the caller's explicitly supplied documents.

## Reading and validating

```typescript
import { directoryKnowledgeSource, directoryAnchorSource, openKnowledgeIndex,
  openGraphQueryPort } from '@vane/knowledge-factory';

const index = openKnowledgeIndex({
  cacheDirectory: '/external/app-data/caches',
  sources: directoryKnowledgeSource([{ packId: 'project', directory: '/project/knowledge' }]),
  anchorSources: directoryAnchorSource([{ packId: 'project', directory: '/project' }]),
});
const graph = openGraphQueryPort({ cacheDirectory: '/external/app-data/caches' });
try {
  index.refresh();
  const report = index.getFreshness(['project', 'architecture/overview']);
  const hit = index.search('知识', { mode: 'inspect' }).hits[0]; // hit.freshness and full original document
  const dependencies = graph.traverse(['project', 'architecture/overview']);
  const dependents = graph.traverse(['project', 'architecture/overview'], {
    direction: 'dependents', max_hops: 5,
  });
  console.log(report, hit, dependencies, dependents);
} finally { graph.close(); index.close(); }
```

`AnchorSourcePort` is a readonly, synchronous injection boundary. Its `read(packId,
path)` returns the actual UTF-8 source text or null for a missing/unmounted source;
other I/O/decoding failures throw and roll back the index refresh. `roots` protects
all mounted source roots from cache writes. The directory adapter interprets an
anchor `path` as a POSIX, pack-source-root-relative path, distinct from a knowledge
document-relative OKF relation. The caller maps each pack to its project/source
root. Absolute paths, traversal, backslashes, stream/device aliases and escaping
symlinks are refused. Filesystem lookup checks exact case on Windows as well.
Missing or case-mismatched files yield explicit unknown, without reading an alias.
Caches must be outside knowledge, source and writer roots, including physical aliases.

`hashAnchorLines(source, [start, end])` uses inclusive 1-based lines. CRLF normalizes
to LF; selected lines join with LF and hash as UTF-8 **without an added final
newline**. Invalid ranges throw. `validateAnchor` searches equal-width line ranges
using the declared content SHA, independently of line offsets. A line shift remains
fresh; successful relocated lines persist only in SQLite, including across reopen.
Zero matching candidates means stale. Multiple equal exact candidates mean unknown;
no cached or lowest-line candidate is selected. `candidates` and `notice` preserve
the ambiguity, and the last confirmed position remains available for inspection.
Optional head/tail hints with multiple fixed-width candidates also remain unknown,
even if only one candidate matches the exact hash. A `trimmedSha256` match yields
stale with `format_or_indent_changed`; trimming each line retains blank lines and
never overrides the exact LF baseline.
Relocation uses an exhaustive fixed-width scan, not a semantic/source parser, and
has no separate byte/time budget for very large anchored source files.

`FreshnessReport` has `state`, `baseState`, `anchors`, `notices` and optional derived
mount state/snapshot SHA. State is computed
from validated content, not a producer's `freshness` field. No anchor baseline,
invalid declared anchor data or missing source gives unknown with a reason. An
unfindable/changed anchored range gives stale. Valid anchors establish byte freshness,
subject to content/mount evidence, expiry and dependency checks. An explicit active
or recovery-required scope gives updating; dependent nodes also become updating.
Conflicts or truncated dependency walks remain unknown. Missing concept identity
returns null. Optional existing
`stale_after` follows ADR-0002: an expired valid deadline also makes stale, an invalid
deadline prevents fresh, date-only means UTC midnight and timestamps need an explicit
RFC3339 offset. Leap-second timestamps are reported unknown rather than guessed.
A future deadline does not replace a missing content-anchor validation baseline.
No `synced_hash` or additional producer field is required.

`depends_on` and `derived_from` point from a document to its upstream dependency.
Only source-pack, case-sensitive concept identities participate. Upstream stale
propagates at most five hops using a cycle-safe visited set; missing/unknown upstream
prevents verified fresh. A truncated dependency recheck makes the affected node unknown
and reports `Freshness propagation truncated at max_hops=5`. Graph traversal defaults to five
hops, accepts an integer `max_hops` from 0 through 100, deduplicates cycles and
reports truncation/missing targets. Start is hop zero. Order is breadth-first with
binary sorted neighbors. Missing start returns an empty result with a notice.

`GraphQueryPort` exposes only `getNode`, `traverse` and `close`, using a separate
`better-sqlite3` readonly connection and SQLite read transactions. It does not
read source files, invoke runtime agents, mutate logical SQLite rows or expose a
database handle. Its reports are the latest committed cache evidence, not a live
source check. The index must refresh to observe filesystem changes. All graph and
freshness results are immutable. See `../store/README.md` for index/search budgets.

Unanchored knowledge requires a caller-owned approved content or mount snapshot
baseline. Source and environment dependencies are checked independently of selected
anchor bytes; pitfalls require both. Approvals remain outside this disposable cache.
Search rechecks current evidence before retrieval; `getFreshness` and the readonly
graph report the latest cached result. Freshness never promotes producer trust into
an execution verification.

## Explicit scoped commits

```typescript
import { directoryKnowledgeWriter } from '@vane/knowledge-factory';
// Supply writer when opening the index, independently from its readonly source port:
// writer: directoryKnowledgeWriter([{ packId: 'project', directory: '/project/knowledge' }])

const batch = index.beginWriteBatch({ packId: 'project', paths: ['architecture/overview.md'] });
const result = index.commitWriteBatch(batch, [{
  path: 'architecture/overview.md',
  content: approvedCompleteMarkdown,
  base_sha256: proposedBaseSha256,
}]);
// Caller must inspect result.status before treating the proposal as applied.
```

`KnowledgeWritePort` is the explicit public filesystem boundary (`pathKey`, `read`,
`write`, `remove`, `roots`). Only mount intended writable knowledge packs; role
authorization, L2/L3 policy and human approval belong to callers. The default
directory writer validates bounded canonical `.md` paths and existing parents,
rejects symbolic links and hard-linked files, and preserves exact caller bytes.
It creates a missing final file but does not initialize directories/projects.
Injected ports must obey the same explicit-path and accurate-read contract.

`beginWriteBatch({packId, paths})` records explicit intended scope and marks indexed
scoped documents updating. It does not infer affected Markdown or snapshot/write
the pack. Scope persists in `preserved.write_batches`/`preserved.write_scopes` in
`<cacheDirectory>.preserved/knowledge-preserved.db`; overlapping physical
paths or pack identities are rejected in a SQLite immediate transaction, including
across cooperating connections sharing that preserved store. Index-cache deletion
retains scopes, results and original-file backups; never delete the `.preserved`
sibling during cache reconstruction. On Windows physical lock keys
fold case, while protocol pack/concept identities remain case-sensitive.

`commitWriteBatch(batch, documents)` accepts a nonempty **subset** of that scope.
Only supplied paths receive content; other scoped/untargeted documents stay byte
identical. Every supplied document, path and hash is validated before source writes.
New content must be a valid marked OKF concept. A `base_sha256` is the exact file
UTF-8 SHA-256 (case-insensitive hex), compatible with future Librarian proposals;
null explicitly requires a new/absent file. It differs from normalized anchor SHA.
Original and staged bytes plus a manifest are written only to external preserved storage
under `write-batches/<id>/` before the first source write. No whole-pack serializer
or frontmatter rewrite is involved. Staging directory physical containment is
checked against that store, including pre-existing junction/symlink aliases.

Base hashes are checked after staging and before each write. Final supplied file
bytes are verified before committing metadata. Successful commits update only the
explicitly supplied document/index rows, then derive current freshness and release
scope. Validation/staging exceptions leave the active handle and scope intact with
no source writes; callers can correct input/retry or `abortWriteBatch(batch)`.
Malformed concurrent source may prevent conflict cache reconciliation and throw;
source remains untouched and scope stays active until corrected/aborted.

Results:

| status | Observable guarantee |
| --- | --- |
| `committed` | All caller documents applied; supplied source/cache rows consistent; scope released. |
| `conflict` | Base changed or batch already settled; no attempted write, concurrent content retained. |
| `rolled_back` | Commit failed; every attempted file restored byte-exactly (new files removed), cache reconciled, scope released. |
| `recovery_required` | Restore or metadata reconciliation failed; evidence directory retained, scope remains locked/updating; do not claim source/cache consistency. |
| `aborted` | Active scope released without writing documents. |

`getWriteBatchResult(id)` retrieves a persisted terminal result (null for absent or
active batches). Recovery evidence includes numbered originals/staged files,
`manifest.json`, and best-effort `recovery.json`; the result also persists in SQLite.
After restoration failure, fix the underlying I/O problem and use the manifest's
exact originals/absence flags for explicit recovery. Automatic recovery or a public
recovery-unlock operation is not supplied; the lock deliberately remains for later
recovery integration. Active handles can be retained by the caller and aborted after
reopen; recovery-required handles cannot masquerade as active/retryable.

This is **in-process all-or-restore on failure**, with explicit failed-restore
evidence. It is not multi-file OS/power-loss atomicity, filesystem snapshot isolation,
or coordination with arbitrary external editors/different caches. Readers of disk
may observe intermediate files. Source roots must stay stable during a commit;
path validation narrows aliases but cannot eliminate hostile path-replacement races.
Crash/power loss can leave partial files and updating locks; the manifest aids
recovery but durability across such failures was not demonstrated. Callers must
serialize cooperating writes through the same preserved store/single-writer owner.

## Reproduction

```powershell
pnpm --filter @vane/knowledge-factory demo:freshness
pnpm --filter @vane/knowledge-factory test
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
```

Demo takes no project argument and creates/deletes only its own temporary pack,
source files and cache, with zero live Agent calls. Expected: `ok=true`, relocated
`fresh` lines `[3,3]`, Markdown unchanged, source mutation `stale`, batch `updating`,
traversal IDs `note,n1,n2,n3,n4,n5` with `max_hops=5` notice, `committed` and
`rolled_back`, originals restored/cache consistent. Demo failure injection performs
a real partial write only in its disposable corpus.

T07 uses 5,000 actual bilingual Markdown files and real temporary SQLite. Initial
population is outside measurement. Delta is one knowledge document plus a source
anchor line shift; timing includes full directory discovery/read, hashing, changed
parsing/indexing, anchor validation and freshness/graph update. No mocks/timer
substitution or omitted source path. It asserts at most 1,000 ms on the test host.
Unchanged documents still read/hash; YAML parsing happens only for changed files.

Primary SQLite API consulted: better-sqlite3 v13.2.0 `docs/api.md` through Context7
(`/wiselibs/better-sqlite3`), transaction rollback, immediate transactions and readonly
connection options. Web lookup of Windows path documentation returned no content;
alias behavior is covered by actual Windows filesystem regression tests.
Red/green and final receipts: `../../tests/P1-04-evidence.md`.
