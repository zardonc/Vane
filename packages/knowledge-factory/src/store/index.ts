import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseOkfDocument, type OkfDocument, type OkfDocumentInput } from '../okf/index.js';
import { initializeSchema } from './schema.js';
import { assertExternalCache } from './sources.js';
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
export interface KnowledgeIndex {
  readonly opening: IndexOpening;
  readonly refresh: () => IndexUpdate;
  readonly getConcept: (key: readonly [string, string]) => OkfDocument | null;
  readonly search: (query: string, budget?: SearchBudget) => KnowledgeSearchResult;
  readonly close: () => void;
}
interface StoredDocument { pack_id: string; rel_path: string; source: string }
function decode(row: StoredDocument | undefined): OkfDocument | null {
  return row ? parseOkfDocument({ packId: row.pack_id, relPath: row.rel_path, source: row.source }) : null;
}
function insertDocument(db: Database.Database, packId: string, document: OkfDocument): void {
  if (document.conceptId === null) return;
  const result = db.prepare(`INSERT INTO nodes(pack_id, concept_id, rel_path, source, sha256)
    VALUES (?, ?, ?, ?, ?)`).run(packId, document.conceptId, document.relPath, document.source, document.sha256);
  db.prepare('INSERT INTO nodes_fts(rowid, text) VALUES (?, ?)')
    .run(result.lastInsertRowid, tokenize(`${document.conceptId}\n${document.source}`).join(' '));
  const edge = db.prepare('INSERT OR IGNORE INTO edges(source_id, type, target_id) VALUES (?, ?, ?)');
  for (const relation of document.console.relations) {
    if (relation.target.kind === 'concept') edge.run(result.lastInsertRowid, relation.type, relation.target.conceptId);
  }
}
function removeDocument(db: Database.Database, packId: string, relPath: string): void {
  db.prepare('DELETE FROM nodes_fts WHERE rowid IN (SELECT id FROM nodes WHERE pack_id = ? AND rel_path = ?)')
    .run(packId, relPath);
  db.prepare('DELETE FROM nodes WHERE pack_id = ? AND rel_path = ?').run(packId, relPath);
  db.prepare('DELETE FROM file_hashes WHERE pack_id = ? AND rel_path = ?').run(packId, relPath);
}
function updateSnapshot(db: Database.Database, inputs: readonly OkfDocumentInput[], rebuild = false): IndexUpdate {
  const documents = inputs.map(input => ({ packId: input.packId, document: parseOkfDocument(input) }));
  const keys = new Set<string>();
  for (const { packId, document } of documents) {
    const key = JSON.stringify([packId, document.relPath]);
    if (keys.has(key)) throw new Error(`Duplicate source identity: ${key}`);
    keys.add(key);
  }
  return db.transaction(() => {
    if (rebuild) db.exec('DELETE FROM edges; DELETE FROM nodes_fts; DELETE FROM nodes; DELETE FROM file_hashes;');
    let updated = 0;
    let unchanged = 0;
    let deleted = 0;
    const existing = db.prepare('SELECT pack_id, rel_path FROM file_hashes').all() as StoredDocument[];
    for (const { packId, document } of documents) {
      const hash = db.prepare('SELECT sha256 FROM file_hashes WHERE pack_id = ? AND rel_path = ?')
        .get(packId, document.relPath) as { sha256: string } | undefined;
      if (hash?.sha256 === document.sha256) { unchanged++; continue; }
      removeDocument(db, packId, document.relPath);
      insertDocument(db, packId, document);
      db.prepare('INSERT INTO file_hashes VALUES (?, ?, ?)').run(packId, document.relPath, document.sha256);
      updated++;
    }
    for (const row of existing) {
      if (keys.has(JSON.stringify([row.pack_id, row.rel_path]))) continue;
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
  const rebuildReason = !meta.schema_version ? 'new' : meta.schema_version !== '1' ? 'schema'
    : meta.icu_version !== icu ? 'icu' : meta.tokenizer_version !== KNOWLEDGE_TOKENIZER_VERSION ? 'tokenizer' : null;
  return db.transaction(() => {
    const update = updateSnapshot(db, inputs, rebuildReason !== null);
    const insert = db.prepare('INSERT OR REPLACE INTO schema_meta VALUES (?, ?)');
    insert.run('schema_version', '1');
    insert.run('icu_version', icu);
    insert.run('tokenizer_version', KNOWLEDGE_TOKENIZER_VERSION);
    return Object.freeze({ ...update, rebuildReason });
  })();
}
export function openKnowledgeIndex(options: {
  readonly cacheDirectory: string;
  readonly sources: KnowledgeSourcePort;
}): KnowledgeIndex {
  assertExternalCache(options.cacheDirectory, options.sources.roots ?? []);
  assertExternalCache(join(options.cacheDirectory, 'knowledge-index.db'), options.sources.roots ?? []);
  const inputs = options.sources.read();
  mkdirSync(options.cacheDirectory, { recursive: true });
  const db = new Database(join(options.cacheDirectory, 'knowledge-index.db'));
  try {
    initializeSchema(db);
    const opening = reconcile(db, inputs);
    return Object.freeze({
      opening,
      refresh: () => updateSnapshot(db, options.sources.read()),
      getConcept: (key: readonly [string, string]) => decode(db.prepare('SELECT * FROM nodes WHERE pack_id = ? AND concept_id = ?')
        .get(...key) as StoredDocument | undefined),
      search: (query: string, budget?: SearchBudget) => searchKnowledge(db, query, budget),
      close: () => { db.close(); },
    });
  } catch (error) { db.close(); throw error; }
}
