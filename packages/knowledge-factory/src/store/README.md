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
  const result = index.search('知识');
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

The directory adapter reads `.md` files recursively, skips symlink entries and dot
directories, and throws on inspection/read errors. It declares the mounted pack
roots automatically. If a pack lives inside a larger project, include that project
root as in the example. Cache directory and database-file physical paths are
checked against declared roots before writes; symlink aliases are checked too.
Neither adapter nor parser initializes projects, rewrites Markdown, or serializes
frontmatter. Original source, unknown fields and original source SHA are retained.

`openKnowledgeIndex` creates/opens `<cacheDirectory>/knowledge-index.db` and reads
the current snapshot. `opening.rebuildReason` is `new`, `icu`, `tokenizer`, `schema`,
or `null`. `schema_meta` stores `schema_version=2`, `icu_version=process.versions.icu`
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
P1-04 adds `node_freshness`, `write_batches` and `write_scopes` to the five original
tables, with `schema_version=2`. Readonly graph, derived freshness, scoped explicit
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
at most `limit` candidates. Literal scanning uses binary `(pack_id, concept_id)`
order and reads at most `literalScanLimit + 1` rows. The extra row detects
`literalScanTruncated`; it does not participate in matching. Recall outside these
candidate bounds is not guaranteed. Row budgets are not byte or wall-clock limits.
Merged candidates deduplicate by node ID, sort literal hits first, then FTS rank,
then binary pack/key order. Results and returned documents are immutable.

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
