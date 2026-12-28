# External knowledge index and search (P1-03 / #4)

The package entry exports `openKnowledgeIndex`, `directoryKnowledgeSource`,
`KNOWLEDGE_TOKENIZER_VERSION`, and their readonly API types. This implementation
uses the existing OKF parser and `better-sqlite3@13.2.0`; it adds no reverse dependency.

```typescript
import { directoryKnowledgeSource, openKnowledgeIndex } from '@vane/knowledge-factory';

const sources = directoryKnowledgeSource([
  { packId: 'project-pack', directory: '/existing/project/knowledge' },
]);
const index = openKnowledgeIndex({
  cacheDirectory: '/external/app-data/caches',
  sources: { ...sources, roots: ['/existing/project'] },
});
try {
  const result = index.search('知识', { mode: 'inspect' }); // explicit source inspection
  const document = index.getConcept(['project-pack', 'architecture/overview']);
  const update = index.refresh();
  // result.hits contains complete parsed documents plus match: 'literal' | 'fts'.
  // document is null if that exact case-sensitive pack/key is absent.
  // update contains updated / unchanged / deleted source-file counts.
  console.log(result, document, update, index.opening);
} finally {
  index.close();
}
```

`KnowledgeSourcePort.read()` synchronously returns the **complete authoritative
snapshot of all mounted packs**, including their UTF-8 sources. A missing file is
a deletion; an empty snapshot explicitly unmounts/removes everything. A failed
read must throw. Refresh/reopen must not substitute cached sources for a failed
source read. Caller-supplied ports may return actual source bytes or text directly.
`roots` lists all on-disk source/project roots to protect; callers supplying an
in-memory-only port need no roots. A custom disk port must declare its roots.

The directory adapter reads `.md` files recursively, rejects unknown links and hard-linked Markdown aliases, excludes dot
directories, and throws on inspection/read errors. Each snapshot inspects current
directory entries, then checks regular-file type and link count on each opened
Markdown descriptor before reading and strictly decoding its complete UTF-8 bytes.
The descriptor closes even if validation or reading fails. Where available,
no-follow and nonblocking open flags also reject leaf links and avoid blocking on
special-file replacements. No file metadata or source bytes are reused between
snapshots. It declares the mounted pack
roots automatically. If a pack lives inside a larger project, include that project
root as in the example. Cache directory and database-file physical paths are
checked against declared roots before writes; symlink aliases are checked too.
Neither adapter nor parser initializes projects, rewrites Markdown, or serializes
frontmatter. Original source, unknown fields and original source SHA are retained.

`openKnowledgeIndex` creates/opens `<cacheDirectory>/knowledge-index.db` and reads
the current snapshot. `opening.rebuildReason` is `new`, `icu`, `tokenizer`, `schema`,
or `null`. `schema_meta` stores `schema_version=9`, `icu_version=process.versions.icu`
and `tokenizer_version=zh-CN-word-unicode61-v1`. An ICU/tokenizer mismatch clears
all derived rows and indexes the supplied **current** source snapshot in one
transaction. Parsing/indexing failure rolls back rows and metadata; opening throws
and closes the connection. A failed source read occurs before cache mutation.
`schema` handles a metadata version mismatch for this schema; migration of unknown
or corrupt database layouts is not provided.

The five logical tables are `nodes`, `edges`, `nodes_fts`, `file_hashes` and
`schema_meta` (FTS5 also maintains SQLite shadow tables). `nodes` has a binary
case-sensitive unique `(pack_id, concept_id)` key. `edges.source_id` cascades on
source deletion; its `target_id` is a normalized concept ID in the source pack and
has **no target foreign key**, so unresolved references survive. Only normalized
concept relations are stored as edges; other original targets remain in source.
P1-04 adds derived `node_freshness`. Compatibility `write_batches`, `write_scopes`
and retired review observations live in the attached preserved store described below.
P1R-02 adds derived `project_facts` and expanded freshness configuration,
with `schema_version=9`. Readonly graph, derived freshness, scoped explicit
writer APIs and their limits are documented in `../freshness/README.md`.
Connections use WAL, NORMAL,
busy timeout 5000 ms and foreign keys ON. The caller owns connection lifetime and
single-writer scheduling.

Refresh decodes and hashes all current files with the parser's exact UTF-8 SHA-256 semantics, parses only changed files and changes index rows
only for changed/new files; unchanged hashes skip index writes. Deleted files and
concepts that become unmarked Markdown lose nodes, FTS rows and outgoing edges.
Nonconcept files still have hash rows. Duplicate normalized source identities are
rejected before any update; normalized paths remain pack-scoped and case-sensitive.
The snapshot source port is intentionally synchronous, with no watcher or daemon.

Search indexes the concept ID plus complete source. Both indexing and query use
`Intl.Segmenter('zh-CN', { granularity: 'word' })`, followed by FTS5 unicode61.
Each query word is quoted and embedded quotes doubled; words are joined with AND.
Input is plain search text, never raw FTS syntax. The literal fallback compares
case-insensitive substrings of the concept ID/source, including Chinese short
substrings, `C++`, `a_b` and Windows/POSIX paths. Punctuation-bearing queries
require the actual literal substring, avoiding `C--`/`a-b` false matches. Case
insensitivity of recall does not change case-sensitive concept identity.

Budgets are explicit and bounded: `search(text, { limit, literalScanLimit })`
defaults to 20 results and 1000 literal candidate rows; maxima are 100 and 10000.
Invalid budgets throw `RangeError`. Queries allow up to 512 UTF-16 units and 32
segmented words, and reject NUL; empty/whitespace queries return no hits. FTS returns
at most `literalScanLimit + 1` candidates; the extra candidate detects `ftsScanTruncated` and is excluded from matching. Literal scanning uses binary `(pack_id, concept_id)`
order and reads at most `literalScanLimit + 1` rows. The extra row detects
`literalScanTruncated`; it does not participate in matching. Recall outside these
candidate bounds is not guaranteed. Row budgets are not byte or wall-clock limits.
Merged candidates deduplicate by node ID, sort literal hits first, then FTS rank,
then binary pack/key order. Results and returned documents are immutable.

## P1R-02: safe retrieval and declared facts

Default `search(text)` returns only `stable + fresh` L2 and confirmed L3 concepts. Risky matches are
filtered before the final result limit, and every hit has `exclusionReasons`.
`search(text, { mode: 'inspect' })` explicitly exposes excluded matches with lifecycle,
layer, freshness and extension-conflict reasons. It does not authorize task injection.
Pitfalls additionally require matching `scope.paths` globs, `scope.tools`, or an
applicable error in the query/`scope.error`. Inspection reports
`scope:pitfall-unmatched`. `superseded_by` retires a card from default retrieval
and inspection keeps the original reference in `superseded-by:<reference>`.
`literalScanLimit` bounds both FTS and literal candidate scans; their separate
truncation flags report incomplete candidate coverage. No retrieval timing/recall
metrics are inferred from correctness tests.

Every search re-reads the authoritative knowledge snapshot and rechecks anchors,
expiry and caller-owned evidence. This reads/hashes unchanged files too; it has no
constant-time latency guarantee. Source failures throw for default retrieval.
Explicit inspection may retain cached matches after a failed recheck, labelled
`source:unavailable`, `freshness:unknown` and a cached-evidence notice.

Supply `evidence: KnowledgeEvidencePort` with the actual workspace/source-version/
environment context and read-only approved content/mount records. Unanchored rules
need a confirmed content SHA or current mount snapshot, with declared dependencies
rechecked against actual source bytes or safe environment digests. Missing, invalid
or ambiguous evidence stays unknown. Pitfalls need source and environment evidence.
These confirmations do not create execution verification or confer write permission.

`previewMount(packId)` returns the physical path/hash manifest, snapshot SHA, added/
changed/removed paths, dependency notices and `requiresConfirmation`. It reads current
sources but neither approves nor refreshes the index. The caller keeps approvals
outside the cache and supplies a confirmation for that snapshot and actual context.
Changed snapshots or dependencies are excluded until confirmed and valid. Same-named
concepts remain pack-isolated. Eligible project L2 `overrides: shared:concept` suppresses
that shared default even if the replacement does not match the current query text;
inspection exposes `overridden:project:concept`.

Supply `projectFacts: directoryProjectFacts(projectId, projectDirectory)` to parse
known top-level package scripts, package-manager and configuration declarations into
the rebuildable `project_facts` table. `lookup_facts(query?, { mode, kind, limit })`
returns `facts` with source/dependency hashes, dependency digest, project ID, the
`declared` level, current state and exclusion reasons. The default limit is 20
(maximum 100). Lookup re-reads known declarations and rejects changed, missing or
added dependency files by default; inspection preserves the old declaration and
reasons. `refresh()` accepts the new declaration snapshot. No script execution,
guessed test filters, Run observations or approval records enter this table.

`declared_trust` is a retained producer-review/source-hash observation in the
separate `<cacheDirectory>.preserved/knowledge-preserved.db`. Observed source
changes retire old events across refresh/reopen and index-cache deletion. The
same preserved store retains compatibility batch scopes/results and original-file
backups. Existing cache records/backups are copied there on first upgrade; originals
are retained. Interrupted copies resume by verifying matching preserved files;
conflicting bytes retain both versions and block completion until reconciled.
Captured freshness configurations from an older schema are discarded on rebuild.
Delete only the disposable cache, never the `.preserved` sibling when
rebuilding retrieval. It contains no execution facts or approval records.
Approval/dependency/declaration reads are captured before index write transactions;
those transactions consume the captured evidence without external filesystem calls.
Declared `sources.resource` references require matching confirmed dependency hashes;
unsupported/uncovered provenance stays unknown even with matching document bytes.
See `../../tests/P1R-02-evidence.md` for the
checkpoint scope and remaining work.

`pnpm --filter @vane/knowledge-factory benchmark:c6` builds 5,000 actual bilingual
Markdown files totaling about 103 MB. Neutral ASCII padding is explicitly synthetic.
It measures 24 positive queries (12 queries, two rounds), Recall@20, nearest-rank
p95 and negative punctuation queries with a declared 10,000-row candidate budget.
Every search still reads/hashes the complete corpus. It separately measures 12
declared-fact lookups and 12 actual project discoveries; its counters describe
public boundary calls and declaration reads, not inferred physical I/O savings.
## Reproduction and user validation

Run from the repository root:

```powershell
pnpm --filter @vane/knowledge-factory test
pnpm --filter @vane/knowledge-factory demo:search
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
```

The repository `pnpm test` runs correctness files in parallel, then runs the existing
freshness test file alone in a later Vitest group. T07 retains the 5,000 real-file
fixture, full metadata/read/hash/anchor path and 1,000 ms assertion; other test
fixtures do not compete with its timed incremental refresh. This is a dedicated
performance measurement, not a claim about throughput under concurrent workload.

The demo accepts no project path and creates/deletes only its own temporary corpus
and external cache. Check `ok: true`, `temporaryDataOnly: true`,
`sourceShaUnchanged: true`, unchanged counts of `0/2/0`, and
`icuRebuild: { updated: 2, unchanged: 0, deleted: 0, rebuildReason: 'icu' }`.
All eight `expectedHits` entries must equal `[["demo", "sample"]]`, including
Chinese path literals. The external ICU fixture modifies a closed real database,
then reopens through the public API; no internal rebuild method is used.

Primary API references consulted: better-sqlite3 official `docs/api.md` (Context7
`/wiselibs/better-sqlite3`), SQLite official `fts5.html` sections 3.1 and 4.3
(Context7 `/websites/sqlite_docs`), plus repository OKF parser docs and ADR-0002.
Web fetch/search returned no usable content; Context7 supplied primary docs.
Red-green receipt: `../../tests/P1-03-evidence.md`.
T07 profiling and full-suite fix receipt: `../../tests/T07-performance-evidence.md`.
