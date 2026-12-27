import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseOkfDocument, type OkfDocument, type OkfDocumentInput } from '../okf/index.js';
import { decodeSource } from '../okf/frontmatter.js';
import { normalizeDocumentPath, normalizeConceptId } from '../okf/paths.js';
import { registerIndexedTrust, withIndexedTrust } from './trust.js';
import { initializeSchema } from './schema.js';
import { assertExternalCache } from './sources.js';
import { registerFreshness, refreshFreshness, readFreshness, type AnchorSourcePort, type FreshnessReport } from '../freshness/index.js';
import { writeBatchApi, type WriteBatchPort } from '../freshness/batches.js';
import type { KnowledgeWritePort } from '../freshness/writer.js';
import { searchKnowledge, tokenize, KNOWLEDGE_TOKENIZER_VERSION, type SearchBudget, type KnowledgeSearchResult } from '../search/index.js';

/** Complete authoritative snapshot; a read failure must throw, never return invented data. */
export interface KnowledgeSourcePort {
  readonly read: () => readonly OkfDocumentInput[];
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
function updateSnapshot(db: Database.Database, inputs: readonly OkfDocumentInput[], rebuild = false): IndexUpdate {
  // Hash the complete authoritative source snapshot, but parse YAML only for actual changes.
  const documents = inputs.map(input => {
    const source = decodeSource(input.source), relPath = normalizeDocumentPath(input.relPath);
    return { packId: input.packId, relPath, source, sha256: createHash('sha256').update(source, 'utf8').digest('hex') };
  });
  const keys = new Set<string>();
  for (const { packId, relPath } of documents) {
    const key = JSON.stringify([packId, relPath.normalize('NFC')]);
    if (keys.has(key)) throw new Error(`Duplicate source identity: ${key}`);
    keys.add(key);
  }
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
      const { packId, relPath, sha256 } = input;
      if (hashes.get(JSON.stringify([packId, relPath])) === sha256) { unchanged++; continue; }
      const document = parseOkfDocument(input);
      const previous = byLogicalPath.get(JSON.stringify([packId, relPath.normalize('NFC')]));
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
function reconcile(db: Database.Database, inputs: readonly OkfDocumentInput[]): IndexOpening {
  const meta = Object.fromEntries((db.prepare('SELECT key, value FROM schema_meta').all() as { key: string; value: string }[])
    .map(row => [row.key, row.value]));
  const icu = process.versions.icu;
  if (!icu) throw new Error('An ICU-enabled Node runtime is required');
  const rebuildReason = !meta.schema_version ? 'new' : meta.schema_version !== '4' ? 'schema'
    : meta.icu_version !== icu ? 'icu' : meta.tokenizer_version !== KNOWLEDGE_TOKENIZER_VERSION ? 'tokenizer' : null;
  return db.transaction(() => {
    const update = updateSnapshot(db, inputs, rebuildReason !== null);
    const insert = db.prepare('INSERT OR REPLACE INTO schema_meta VALUES (?, ?)');
    insert.run('schema_version', '4');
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
}): KnowledgeIndex {
  const roots = [...options.sources.roots ?? [], ...options.anchorSources?.roots ?? [], ...options.writer?.roots ?? []];
  assertExternalCache(options.cacheDirectory, roots);
  assertExternalCache(join(options.cacheDirectory, 'knowledge-index.db'), roots);
  const inputs = options.sources.read();
  mkdirSync(options.cacheDirectory, { recursive: true });
  const db = new Database(join(options.cacheDirectory, 'knowledge-index.db'));
  try {
    initializeSchema(db);
    const opening = db.transaction(() => {
      const opening = reconcile(db, inputs); refreshFreshness(db, options.anchorSources); return opening;
    })();
    return Object.freeze({
      ...writeBatchApi(db, options.cacheDirectory, options.writer, (inputs, removed = []) => {
        for (const [packId, path] of removed) removeDocument(db, packId, path);
        for (const input of inputs) {
          const document = parseOkfDocument(input);
          removeDocument(db, input.packId, document.relPath); insertDocument(db, input.packId, document);
          db.prepare('INSERT INTO file_hashes VALUES (?, ?, ?)').run(input.packId, document.relPath, document.sha256);
        }
      }, () => refreshFreshness(db, options.anchorSources)),
      opening,
      refresh: () => { const inputs = options.sources.read(); return db.transaction(() => {
        const result = updateSnapshot(db, inputs); refreshFreshness(db, options.anchorSources); return result;
      })(); },
      getFreshness: (key: readonly [string, string]) => readFreshness(db, [key[0], normalizeConceptId(key[1])]),
      getConcept: (key: readonly [string, string]) => decode(db, db.prepare('SELECT * FROM nodes WHERE pack_id = ? AND concept_id = ?')
        .get(key[0], normalizeConceptId(key[1])) as StoredDocument | undefined),
      search: (query: string, budget?: SearchBudget) => searchKnowledge(db, query, budget),
      close: () => { db.close(); },
    });
  } catch (error) { db.close(); throw error; }
}
