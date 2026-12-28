import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryKnowledgeSource, directoryKnowledgeWriter, openKnowledgeIndex } from '../src/index.js';

test.each([false, true, 'conflict'] as const)('legacy recovery scopes and originals survive upgrade and disposable-cache deletion (interrupted copy: %s)', (interrupted) => {
  const root = mkdtempSync(join(tmpdir(), 'vane-preserved-upgrade-'));
  const pack = join(root, 'pack'), cacheDirectory = join(root, 'cache');
  mkdirSync(pack); mkdirSync(cacheDirectory);
  const original = '---\ntype: note\n---\noriginal';
  const current = '---\ntype: note\n---\npartially applied';
  writeFileSync(join(pack, 'note.md'), current);
  const legacyEvidence = join(cacheDirectory, 'write-batches', 'legacy');
  mkdirSync(legacyEvidence, { recursive: true });
  writeFileSync(join(legacyEvidence, '0.original'), original);
  const legacyResult = { status: 'recovery_required', error: 'restore failed', evidenceDirectory: legacyEvidence };
  const legacy = new Database(join(cacheDirectory, 'knowledge-index.db'));
  try {
    // The pre-upgrade cache owned these compatibility tables and backup files.
    legacy.exec(`CREATE TABLE write_batches (id TEXT PRIMARY KEY, pack_id TEXT NOT NULL,
      paths_json TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT);
      CREATE TABLE write_scopes (batch_id TEXT NOT NULL, pack_id TEXT NOT NULL,
      rel_path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE, PRIMARY KEY(pack_id, rel_path));`);
    legacy.prepare('INSERT INTO write_batches VALUES (?, ?, ?, ?, ?)')
      .run('legacy', 'p', '["note.md"]', 'recovery_required', JSON.stringify(legacyResult));
    legacy.prepare('INSERT INTO write_scopes VALUES (?, ?, ?, ?)')
      .run('legacy', 'p', 'note.md', join(pack, 'note.md').toLowerCase());
  } finally { legacy.close(); }
  if (interrupted) {
    // Simulate a completed backup copy followed by interruption before the marker commits.
    cpSync(join(cacheDirectory, 'write-batches'), join(`${cacheDirectory}.preserved`, 'write-batches'), { recursive: true });
  }
  const options = { cacheDirectory, sources: directoryKnowledgeSource([{ packId: 'p', directory: pack }]),
    writer: directoryKnowledgeWriter([{ packId: 'p', directory: pack }]) };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    if (interrupted === 'conflict') {
      const copiedOriginal = join(`${cacheDirectory}.preserved`, 'write-batches', 'legacy', '0.original');
      writeFileSync(copiedOriginal, 'conflicting preserved original');
      expect(() => openKnowledgeIndex(options)).toThrow(/Conflicting preserved recovery backup/);
      expect(readFileSync(copiedOriginal, 'utf8')).toBe('conflicting preserved original');
      expect(readFileSync(join(legacyEvidence, '0.original'), 'utf8')).toBe(original);
      writeFileSync(copiedOriginal, original); // Explicit fixture reconciliation permits retry.
    }
    index = openKnowledgeIndex(options);
    const evidenceDirectory = join(`${cacheDirectory}.preserved`, 'write-batches', 'legacy');
    expect(index.getWriteBatchResult('legacy')).toEqual({ ...legacyResult, evidenceDirectory });
    expect(readFileSync(join(legacyEvidence, '0.original'), 'utf8')).toBe(original);
    index.close(); index = openKnowledgeIndex(options); // Migration is idempotent.
    expect(index.getFreshness(['p', 'note'])?.state).toBe('updating');
    index.close(); index = undefined;
    rmSync(cacheDirectory, { recursive: true });
    index = openKnowledgeIndex(options);
    expect(index.getWriteBatchResult('legacy')).toEqual({ ...legacyResult, evidenceDirectory });
    expect(() => index!.beginWriteBatch({ packId: 'p', paths: ['note.md'] })).toThrow(/locked/);
    expect(index.getFreshness(['p', 'note'])?.state).toBe('updating');
    expect(readFileSync(join(evidenceDirectory, '0.original'), 'utf8')).toBe(original);
    expect(readFileSync(join(pack, 'note.md'), 'utf8')).toBe(current);
  } finally { index?.close(); rmSync(root, { recursive: true, force: true }); }
});

test.each([false, true])('schema-8 freshness config is rebuilt before reuse (anchored: %s)', (anchored) => {
  const root = mkdtempSync(join(tmpdir(), 'vane-config-upgrade-'));
  const cacheDirectory = join(root, 'cache');
  const hash = createHash('sha256').update('hello').digest('hex');
  const source = `---\ntype: Rule\n${anchored ? '' : 'sources: [{resource: code.txt}]\n'}x_vane:\n  layer: L2\n${anchored ? `  anchors: [{path: code.txt, lines: [1, 1], sha256: ${hash}}]\n` : ''}---\nUpgraded rule.`;
  const context = { workspaceId: 'workspace', sourceVersion: 'v1', environmentDigest: hash };
  const options = { cacheDirectory, sources: { read: () => [{ packId: 'p', relPath: 'rule.md', source }] },
    anchorSources: { read: () => 'hello' }, evidence: { context, read: () => ({ contents: [{ context,
      approvalRef: 'fixture', key: ['p', 'rule'] as const, sha256: createHash('sha256').update(source).digest('hex'), dependencies: [] }] }) } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex(options); index.close(); index = undefined;
    const old = new Database(join(cacheDirectory, 'knowledge-index.db'));
    try {
      old.prepare("UPDATE schema_meta SET value='8' WHERE key='schema_version'").run();
      const rows = old.prepare('SELECT node_id, config_json FROM node_freshness').all() as { node_id: number; config_json: string }[];
      for (const row of rows) {
        const config = JSON.parse(row.config_json) as Record<string, unknown>; delete config.declared;
        old.prepare('UPDATE node_freshness SET config_json=? WHERE node_id=?').run(JSON.stringify(config), row.node_id);
      }
    } finally { old.close(); }
    index = openKnowledgeIndex(options);
    expect(index.opening.rebuildReason).toBe('schema');
    expect(index.getFreshness(['p', 'rule'])?.state).toBe(anchored ? 'fresh' : 'unknown');
    expect(index.search('Upgraded rule').hits).toHaveLength(anchored ? 1 : 0);
  } finally { index?.close(); rmSync(root, { recursive: true, force: true }); }
});
