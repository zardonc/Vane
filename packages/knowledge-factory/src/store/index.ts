import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from 'node:crypto';
import { parseOkfDocument, type OkfDocument, type OkfDocumentInput } from '../okf/index.js';
import { decodeSource } from '../okf/frontmatter.js';
import { normalizeDocumentPath, normalizeConceptId } from '../okf/paths.js';
import { freezeValue } from '../okf/values.js';
import { registerIndexedTrust, withIndexedTrust } from './trust.js';
import { initializeSchema } from './schema.js';
import { attachPreservedState } from './preserved.js';
import { captureRecheck } from '../freshness/recheck.js';
import { assertExternalCache } from './sources.js';
import { previewMount, type KnowledgeMountPreview } from './mounts.js';
import { lookupFacts, refreshProjectFacts, type ProjectFactsPort, type FactLookupBudget, type FactLookupResult } from './facts.js';
import { registerFreshness, refreshFreshness, readFreshness, type AnchorSourcePort, type FreshnessReport, type KnowledgeEvidencePort } from '../freshness/index.js';
import { writeBatchApi, type WriteBatchPort } from '../freshness/batches.js';
import type { KnowledgeWritePort } from '../freshness/writer.js';
import { searchKnowledge, tokenize, KNOWLEDGE_TOKENIZER_VERSION, type SearchBudget, type KnowledgeSearchResult } from '../search/index.js';

/** Complete authoritative snapshot; a read failure must throw, never return invented data. */
export interface KnowledgeSourcePort {
  readonly read: () => readonly OkfDocumentInput[];
  readonly close?: () => void;
  /** All on-disk source/project roots; caches are rejected inside them, including symlink aliases. */
  readonly roots?: readonly string[];
}
export interface IndexUpdate {
  readonly updated: number;
  readonly unchanged: number;
  readonly deleted: number;
}
export interface IndexOpening extends IndexUpdate {
  readonly rebuildReason: 'new' | 'icu' | 'tokenizer' | 'schema' | null;
}
export interface KnowledgeIndex extends WriteBatchPort {
  readonly opening: IndexOpening;
  readonly refresh: () => IndexUpdate;
  readonly getConcept: (key: readonly [string, string]) => OkfDocument | null;
  readonly getFreshness: (key: readonly [string, string]) => FreshnessReport | null;
  readonly search: (query: string, budget?: SearchBudget) => KnowledgeSearchResult;
  /** Current, bounded concept inventory with the same admission rules as search. */
  readonly inspectKnowledge: (query?: string, budget?: SearchBudget) => KnowledgeSearchResult;
  readonly previewMount: (packId: string) => KnowledgeMountPreview;
  readonly lookup_facts: (query?: string, budget?: FactLookupBudget) => FactLookupResult;
  readonly close: () => void;
}
interface StoredDocument { pack_id: string; rel_path: string; source: string }
function decode(db: Database.Database, row: StoredDocument | undefined): OkfDocument | null {
  return row ? withIndexedTrust(db, parseOkfDocument({ packId: row.pack_id, relPath: row.rel_path, source: row.source })) : null;
}
function insertDocument(db: Database.Database, packId: string, document: OkfDocument): void {
  if (document.conceptId === null) return;
  const result = db.prepare(`INSERT INTO nodes(pack_id, concept_id, rel_path, source, sha256)
    VALUES (?, ?, ?, ?, ?)`).run(packId, document.key![1], document.relPath, document.source, document.sha256);
  registerFreshness(db, result.lastInsertRowid, document);
  registerIndexedTrust(db, document);
  db.prepare('INSERT INTO nodes_fts(rowid, text) VALUES (?, ?)')
    .run(result.lastInsertRowid, tokenize(`${document.conceptId}\n${document.source}`).join(' '));
  const edge = db.prepare('INSERT OR IGNORE INTO edges(source_id, type, target_id) VALUES (?, ?, ?)');
  for (const relation of document.console.relations) {
    if (relation.target.kind === 'concept') edge.run(result.lastInsertRowid, relation.type, normalizeConceptId(relation.target.conceptId));
  }
}
function removeDocument(db: Database.Database, packId: string, relPath: string): void {
  db.prepare('DELETE FROM nodes_fts WHERE rowid IN (SELECT id FROM nodes WHERE pack_id = ? AND rel_path = ?)')
    .run(packId, relPath);
  db.prepare('DELETE FROM nodes WHERE pack_id = ? AND rel_path = ?').run(packId, relPath);
  db.prepare('DELETE FROM file_hashes WHERE pack_id = ? AND rel_path = ?').run(packId, relPath);
}
function prepareSnapshot(inputs: readonly OkfDocumentInput[]) {
  // Hash the complete authoritative source snapshot, but parse YAML only for actual changes.
  const documents = inputs.map(input => {
    const source = decodeSource(input.source), relPath = normalizeDocumentPath(input.relPath);
    return { packId: input.packId, relPath, source, sha256: hash('sha256', source, 'hex'),
      key: JSON.stringify([input.packId, relPath.normalize('NFC')]), physicalKey: JSON.stringify([input.packId, relPath]) };
  });
  const keys = new Set<string>();
  for (const { key } of documents) {
    if (keys.has(key)) throw new Error(`Duplicate source identity: ${key}`);
    keys.add(key);
  }
  return documents;
}
function updateSnapshot(db: Database.Database, documents: ReturnType<typeof prepareSnapshot>, rebuild = false): IndexUpdate {
  const keys = new Set(documents.map(input => input.key));
  return db.transaction(() => {
    if (rebuild) {
      // Preserve observed old-source review baselines when upgrading a pre-trust cache.
      for (const row of db.prepare('SELECT * FROM nodes').all() as StoredDocument[]) {
        registerIndexedTrust(db, parseOkfDocument({ packId: row.pack_id, relPath: row.rel_path, source: row.source }));
      }
      db.exec('DELETE FROM edges; DELETE FROM nodes_fts; DELETE FROM nodes; DELETE FROM file_hashes;');
    }
    let updated = 0;
    let unchanged = 0;
    let deleted = 0;
    const existing = db.prepare('SELECT pack_id, rel_path, sha256 FROM file_hashes').all() as (StoredDocument & { sha256: string })[];
    const hashes = new Map(existing.map(row => [JSON.stringify([row.pack_id, row.rel_path]), row.sha256]));
    const byLogicalPath = new Map(existing.map(row => [JSON.stringify([row.pack_id, row.rel_path.normalize('NFC')]), row]));
    const saveHash = db.prepare('INSERT INTO file_hashes VALUES (?, ?, ?)');
    for (const input of documents) {
      const { packId, sha256 } = input;
      if (hashes.get(input.physicalKey) === sha256) { unchanged++; continue; }
      const document = parseOkfDocument(input);
      const previous = byLogicalPath.get(input.key);
      if (previous && previous.rel_path !== document.relPath) removeDocument(db, packId, previous.rel_path);
      removeDocument(db, packId, document.relPath);
      insertDocument(db, packId, document);
      saveHash.run(packId, document.relPath, document.sha256);
      updated++;
    }
    for (const row of existing) {
      if (keys.has(JSON.stringify([row.pack_id, row.rel_path.normalize('NFC')]))) continue;
      removeDocument(db, row.pack_id, row.rel_path);
      deleted++;
    }
    return Object.freeze({ updated, unchanged, deleted });
  })();
}
function reconcile(db: Database.Database, inputs: ReturnType<typeof prepareSnapshot>): IndexOpening {
  const meta = Object.fromEntries((db.prepare('SELECT key, value FROM schema_meta').all() as { key: string; value: string }[])
    .map(row => [row.key, row.value]));
  const icu = process.versions.icu;
  if (!icu) throw new Error('An ICU-enabled Node runtime is required');
  const rebuildReason = !meta.schema_version ? 'new' : meta.schema_version !== '9' ? 'schema'
    : meta.icu_version !== icu ? 'icu' : meta.tokenizer_version !== KNOWLEDGE_TOKENIZER_VERSION ? 'tokenizer' : null;
  return db.transaction(() => {
    const update = updateSnapshot(db, inputs, rebuildReason !== null);
    const insert = db.prepare('INSERT OR REPLACE INTO schema_meta VALUES (?, ?)');
    insert.run('schema_version', '9');
    insert.run('icu_version', icu);
    insert.run('tokenizer_version', KNOWLEDGE_TOKENIZER_VERSION);
    return Object.freeze({ ...update, rebuildReason });
  })();
}
export function openKnowledgeIndex(options: {
  readonly cacheDirectory: string;
  readonly sources: KnowledgeSourcePort;
  readonly anchorSources?: AnchorSourcePort;
  readonly writer?: KnowledgeWritePort;
  readonly evidence?: KnowledgeEvidencePort;
  readonly projectFacts?: ProjectFactsPort;
}): KnowledgeIndex {
  const roots = [...options.sources.roots ?? [], ...options.anchorSources?.roots ?? [], ...options.writer?.roots ?? [], ...options.projectFacts?.roots ?? []];
  assertExternalCache(options.cacheDirectory, roots);
  assertExternalCache(join(options.cacheDirectory, 'knowledge-index.db'), roots);
  let inputs: ReturnType<typeof prepareSnapshot>;
  let db: Database.Database;
  try {
    inputs = prepareSnapshot(options.sources.read());
    mkdirSync(options.cacheDirectory, { recursive: true });
    db = new Database(join(options.cacheDirectory, 'knowledge-index.db'));
  } catch (error) { options.sources.close?.(); throw error; }
  try {
    initializeSchema(db);
    const preservedDirectory = attachPreservedState(db, options.cacheDirectory, roots);
    const snapshot = captureRecheck(db, inputs, options.anchorSources, options.evidence, options.projectFacts);
    const opening = db.transaction(() => {
      const opening = reconcile(db, inputs);
      refreshFreshness(db, snapshot.sources, snapshot.evidence, opening.rebuildReason ? undefined : snapshot.configurations);
      refreshProjectFacts(db, snapshot.facts); return opening;
    })();
    return Object.freeze({
      ...writeBatchApi(db, preservedDirectory, options.writer, (inputs, removed = []) => {
        for (const [packId, path] of removed) removeDocument(db, packId, path);
        for (const input of inputs) {
          const document = parseOkfDocument(input);
          removeDocument(db, input.packId, document.relPath); insertDocument(db, input.packId, document);
          db.prepare('INSERT INTO file_hashes VALUES (?, ?, ?)').run(input.packId, document.relPath, document.sha256);
        }
      }, () => {
        const inputs = prepareSnapshot(options.sources.read());
        const snapshot = captureRecheck(db, inputs, options.anchorSources, options.evidence);
        return () => refreshFreshness(db, snapshot.sources, snapshot.evidence, snapshot.configurations);
      }),
      opening,
      refresh: () => { const inputs = prepareSnapshot(options.sources.read());
        const snapshot = captureRecheck(db, inputs, options.anchorSources, options.evidence, options.projectFacts);
        return db.transaction(() => {
        const result = updateSnapshot(db, inputs); refreshFreshness(db, snapshot.sources, snapshot.evidence, snapshot.configurations);
        refreshProjectFacts(db, snapshot.facts); return result;
      })(); },
      getFreshness: (key: readonly [string, string]) => readFreshness(db, [key[0], normalizeConceptId(key[1])]),
      getConcept: (key: readonly [string, string]) => decode(db, db.prepare('SELECT * FROM nodes WHERE pack_id = ? AND concept_id = ?')
        .get(key[0], normalizeConceptId(key[1])) as StoredDocument | undefined),
      search: (query: string, budget?: SearchBudget) => {
        let unavailable = false;
        try {
          const inputs = prepareSnapshot(options.sources.read());
          const snapshot = captureRecheck(db, inputs, options.anchorSources, options.evidence);
          db.transaction(() => { updateSnapshot(db, inputs); refreshFreshness(db, snapshot.sources, snapshot.evidence, snapshot.configurations); })();
        } catch (error) { if (budget?.mode !== 'inspect') throw error; unavailable = true; }
        const result = searchKnowledge(db, query, budget);
        return unavailable ? freezeValue({ ...result, hits: result.hits.map(hit => ({ ...hit,
          freshness: { ...hit.freshness, state: 'unknown' as const, notices: [...hit.freshness.notices, 'Current source recheck failed; cached evidence only'] },
          exclusionReasons: [...hit.exclusionReasons.filter(reason => !reason.startsWith('freshness:')), 'source:unavailable', 'freshness:unknown'],
        })) }) : result;
      },
      previewMount: (packId: string) => previewMount(options.sources.read(), packId, options.evidence, options.anchorSources),
      inspectKnowledge: (query = '', budget?: SearchBudget) => {
        const inputs = prepareSnapshot(options.sources.read());
        const snapshot = captureRecheck(db, inputs, options.anchorSources, options.evidence);
        db.transaction(() => { updateSnapshot(db, inputs); refreshFreshness(db, snapshot.sources, snapshot.evidence, snapshot.configurations); })();
        return searchKnowledge(db, query, budget, true);
      },
      lookup_facts: (query?: string, budget?: FactLookupBudget) => lookupFacts(db, options.projectFacts, query, budget),
      close: () => { try { db.close(); } finally { options.sources.close?.(); } },
    });
  } catch (error) { db.close(); options.sources.close?.(); throw error; }
}
