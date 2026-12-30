import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { openKnowledgeIndex, directoryKnowledgeSource, type OkfDocumentInput } from '../src/index.js';

test('a concept is retrievable by its case-sensitive pack key from an external persistent index', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-index-'));
  const source = '---\ntype: note\ncustom: retained\n---\nEnglish knowledge\n';
  const sources = { read: () => [{ packId: 'pack', relPath: 'Note.md', source }] };
  try {
    const index = openKnowledgeIndex({ cacheDirectory: root, sources });
    expect(index.getConcept(['pack', 'Note'])).toMatchObject({ source, frontmatter: { custom: 'retained' } });
    expect(index.getConcept(['pack', 'note'])).toBeNull();
    index.close();
    const reopened = openKnowledgeIndex({ cacheDirectory: root, sources });
    expect(reopened.opening).toMatchObject({ rebuildReason: null, updated: 0, unchanged: 1 });
    expect(reopened.getConcept(['pack', 'Note'])?.source).toBe(source);
    reopened.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('directory sources index real Markdown read-only and refuse cache writes within the source directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-directory-'));
  const pack = join(root, 'pack');
  mkdirSync(pack);
  const source = '---\ntype: note\nx_unknown: retained\n---\n知识 C++';
  writeFileSync(join(pack, 'note.md'), source);
  try {
    const sources = directoryKnowledgeSource([{ packId: 'p', directory: pack }]);
    expect(() => openKnowledgeIndex({ cacheDirectory: join(pack, 'caches'), sources })).toThrow(/outside/);
    expect(readdirSync(pack)).toEqual(['note.md']);
    const index = openKnowledgeIndex({ cacheDirectory: join(root, 'caches'), sources });
    try {
      expect(index.search('C++', { mode: 'inspect' }).hits.map(hit => hit.document.key)).toEqual([['p', 'note']]);
      expect(index.getConcept(['p', 'note'])?.source).toBe(source);
      expect(readFileSync(join(pack, 'note.md'), 'utf8')).toBe(source);
      expect(readdirSync(pack)).toEqual(['note.md']);
    } finally { index.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('incremental refresh rejects duplicate normalized source paths atomically and retains old recall', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-atomic-'));
  let documents: readonly OkfDocumentInput[] = [{ packId: 'p', relPath: 'one.md', source: '---\ntype: note\n---\noriginal' }];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  try {
    documents = [
      { packId: 'p', relPath: 'one.md', source: '---\ntype: note\n---\nreplacement' },
      { packId: 'p', relPath: './one.md', source: '---\ntype: note\n---\nduplicate' },
    ];
    expect(() => index.refresh()).toThrow(/Duplicate/);
    expect(index.search('original', { mode: 'inspect' }).hits.map(hit => hit.document.key)).toEqual([['p', 'one']]);
    expect(index.search('replacement', { mode: 'inspect' }).hits).toEqual([]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test.each([
  ['icu_version', 'icu'], ['tokenizer_version', 'tokenizer'],
] as const)('C6 reopening after externally changed %s rebuilds from the authoritative source port', (metadataKey, reason) => {
  const root = mkdtempSync(join(tmpdir(), 'vane-icu-'));
  const sources = { read: () => [{ packId: 'p', relPath: 'note.md', source: '---\ntype: note\n---\n知识工厂 C++' }] };
  try {
    const first = openKnowledgeIndex({ cacheDirectory: root, sources });
    const before = first.search('工厂', { mode: 'inspect' });
    first.close();
    // Deliberate external fixture/setup boundary, not a private index method or verification query.
    const fixture = new Database(join(root, 'knowledge-index.db'));
    try { fixture.prepare('INSERT OR REPLACE INTO schema_meta VALUES (?, ?)').run(metadataKey, 'fixture-old-version'); }
    finally { fixture.close(); }
    const reopened = openKnowledgeIndex({ cacheDirectory: root, sources });
    try {
      expect(reopened.opening).toMatchObject({ rebuildReason: reason, updated: 1, unchanged: 0 });
      expect(reopened.search('工厂', { mode: 'inspect' })).toEqual(before);
    } finally { reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('incremental indexing skips unchanged files, replaces changed concepts and deletes stale recall across packs', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-incremental-'));
  let documents: readonly OkfDocumentInput[] = [
    { packId: 'A', relPath: 'Note.md', source: '---\ntype: note\n---\noldword' },
    { packId: 'A', relPath: 'note.md', source: '---\ntype: note\n---\nkeepword' },
    { packId: 'B', relPath: 'Note.md', source: '---\ntype: note\n---\ndeleteword' },
  ];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  try {
    expect(index.opening).toMatchObject({ updated: 3, unchanged: 0, deleted: 0 });
    expect(index.refresh()).toEqual({ updated: 0, unchanged: 3, deleted: 0 });
    documents = [
      { packId: 'A', relPath: 'Note.md', source: '---\ntype: note\nx_console:\n  relations:\n    - type: depends_on\n      target: /missing.md\n---\nnewword' },
      documents[1]!,
    ];
    expect(index.refresh()).toEqual({ updated: 1, unchanged: 1, deleted: 1 });
    expect(index.search('oldword', { mode: 'inspect' }).hits).toEqual([]);
    expect(index.search('deleteword', { mode: 'inspect' }).hits).toEqual([]);
    expect(index.search('newword', { mode: 'inspect' }).hits.map(hit => hit.document.key)).toEqual([['A', 'Note']]);
    expect(index.getConcept(['A', 'Note'])?.console.relations).toMatchObject([
      { type: 'depends_on', target: { kind: 'concept', conceptId: 'missing' } },
    ]);
    expect(index.getConcept(['B', 'Note'])).toBeNull();
    documents = [{ packId: 'A', relPath: 'Note.md', source: 'plain unmarked Markdown' }];
    expect(index.refresh()).toEqual({ updated: 1, unchanged: 0, deleted: 1 });
    expect(index.search('newword', { mode: 'inspect' }).hits).toEqual([]);
    expect(index.getConcept(['A', 'Note'])).toBeNull();
    documents = [];
    expect(index.refresh()).toEqual({ updated: 0, unchanged: 0, deleted: 1 });
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('search merges and deduplicates FTS/literal hits in deterministic pack-key order and reports bounded scans', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-budget-'));
  const documents = [
    { packId: 'B', relPath: 'z.md', source: '---\ntype: note\n---\n数据库 C++' },
    { packId: 'A', relPath: 'a.md', source: '---\ntype: note\n---\n数据库 C++' },
    { packId: 'A', relPath: 'b.md', source: '---\ntype: note\n---\nC-- a-b' },
    { packId: 'A', relPath: 'c.md', source: '---\ntype: note\n---\nknowledge supports reliable retrieval' },
  ];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  try {
    expect(index.search('数据库', { mode: 'inspect' }).hits.map(hit => hit.document.key)).toEqual([['A', 'a'], ['B', 'z']]);
    expect(index.search('C++', { mode: 'inspect' }).hits.map(hit => hit.document.key)).toEqual([['A', 'a'], ['B', 'z']]);
    expect(index.search('knowledge retrieval', { mode: 'inspect' }).hits).toMatchObject([{ document: { key: ['A', 'c'] }, match: 'fts' }]);
    expect(index.search('据库', { mode: 'inspect', literalScanLimit: 1 })).toMatchObject({ literalScanTruncated: true,
      hits: [{ document: { key: ['A', 'a'] } }] });
    expect(index.search('据库', { mode: 'inspect', limit: 1 }).hits).toHaveLength(1);
    expect(() => index.search('x', { mode: 'inspect', literalScanLimit: 10_001 })).toThrow(RangeError);
    expect(() => index.search('x', { mode: 'inspect', limit: 0 })).toThrow(RangeError);
    expect(() => index.search('x'.repeat(513))).toThrow(RangeError);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('failed source reads and malformed refreshes retain old recall and never claim recovery success', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-failure-'));
  const valid = [{ packId: 'p', relPath: 'note.md', source: '---\ntype: note\n---\noriginal' }];
  let unavailable = false;
  let documents = valid;
  const sources = { read: () => { if (unavailable) throw new Error('source unavailable'); return documents; } };
  const index = openKnowledgeIndex({ cacheDirectory: root, sources });
  try {
    unavailable = true;
    expect(() => index.refresh()).toThrow('source unavailable');
    expect(index.search('original', { mode: 'inspect' }).hits).toHaveLength(1);
    expect(index.search('original', { mode: 'inspect' }).hits[0]).toMatchObject({ freshness: { state: 'unknown' },
      exclusionReasons: expect.arrayContaining(['source:unavailable', 'freshness:unknown']) });
    expect(() => index.search('original')).toThrow('source unavailable');
    unavailable = false;
    documents = [{ packId: 'p', relPath: 'note.md', source: '---\ntype: [\n---\nbad' }];
    expect(() => index.refresh()).toThrow();
    expect(index.getConcept(['p', 'note'])?.source).toBe(valid[0]!.source);
  } finally { index.close(); }
  try {
    const fixture = new Database(join(root, 'knowledge-index.db'));
    try { fixture.prepare('UPDATE schema_meta SET value = ? WHERE key = ?').run('old', 'icu_version'); }
    finally { fixture.close(); }
    unavailable = true;
    expect(() => openKnowledgeIndex({ cacheDirectory: root, sources })).toThrow('source unavailable');
    unavailable = false;
    documents = valid;
    const recovered = openKnowledgeIndex({ cacheDirectory: root, sources });
    try {
      expect(recovered.opening).toMatchObject({ rebuildReason: 'icu', updated: 1, unchanged: 0 });
      expect(recovered.search('original', { mode: 'inspect' }).hits).toHaveLength(1);
    } finally { recovered.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C6 recalls Chinese substrings, English words and code/path literals without FTS syntax errors', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-c6-'));
  const body = '知识工厂 数据库检索 Elasticsearch implementation C++ a_b C:\\src\\知识库\\a_b.cpp /usr/local/知识库/a_b.cpp';
  const sources = { read: () => [
    { packId: 'p', relPath: 'hit.md', source: `---\ntype: note\n---\n${body}` },
    { packId: 'p', relPath: 'other.md', source: '---\ntype: note\n---\nunrelated' },
  ] };
  const index = openKnowledgeIndex({ cacheDirectory: root, sources });
  try {
    for (const query of ['知识', '工厂', '据库', '数据库检索', 'implementation', 'IMPLEMENTATION',
      'C++', 'a_b', 'C:\\src\\知识库\\a_b.cpp', '/usr/local/知识库/a_b.cpp']) {
      expect(index.search(query, { mode: 'inspect' }).hits.map(hit => hit.document.key), query).toEqual([['p', 'hit']]);
    }
    for (const query of ['"', 'AND OR NOT', '*', 'a:b', '(', '"unterminated', '\\', 'NEAR(a_b)']) {
      expect(() => index.search(query, { mode: 'inspect' }), query).not.toThrow();
    }
    expect(index.search('', { mode: 'inspect' })).toMatchObject({ hits: [] });
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
