# Freshness, read-only graph and preserved legacy batches

Approved 2026-12-25. These APIs remain independent of Agents, the orchestrator and
Librarian. Source Markdown and producer fields remain authoritative; freshness,
relocated line offsets and relation propagation are derived external SQLite data.
Automatic discovery, indexing, reopening and source validation never write source
Markdown. The orchestrator owns approved writes through the single-file IO primitive.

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

## Single-file IO and preserved legacy recovery

Under ADR-0003 and spec #25, the production index has no factory-level batch
mutation authority. `beginWriteBatch`, `commitWriteBatch` and `abortWriteBatch`
and the public `WriteBatch*` exports have been retired. The orchestrator owns
human approval, Target locks, durable intents, backups and recovery. Its approved
single-file writes use `directoryKnowledgeWriter`; the factory provides atomic
IO and derived indexing, and does not decide whether a write is authorized.

Historical unfinished batches, scopes and original backups are migrated into
the adjacent preserved store before disposable-cache rebuilds. `hasPendingWrite`
performs the read-only scope gate; `getWriteBatchResult` reads the retained result.
The `updating` exclusion remains active until the owning recovery workflow resolves
that history. Cache deletion never deletes the preserved evidence or permits a
new approval to bypass its physical scope.

Historical producers live only in `tests/fixtures/legacy-index.ts` and
`tests/fixtures/legacy-batches.ts`. They construct compatibility fixtures and are
absent from the production package API. Existing preservation, scope, rollback
and migration regressions continue to exercise those retained historical formats.
The freshness demo now demonstrates read-only validation and owned single-file IO.
