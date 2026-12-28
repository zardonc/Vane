import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { directoryKnowledgeSource, openKnowledgeIndex, KNOWLEDGE_TOKENIZER_VERSION, type KnowledgeIndex } from '../index.js';

const queries = ['知识', '工厂', '据库', 'implementation', 'C++', 'a_b',
  'C:\\src\\知识库\\a_b.cpp', '/usr/local/知识库/a_b.cpp'];
function corpus(root: string): string {
  const pack = join(root, 'pack');
  mkdirSync(pack);
  const source = '---\ntype: note\ncustom_extension:\n  retained: yes\nx_console:\n  relations:\n    - type: depends_on\n      target: /missing.md\n---\n'
    + '知识工厂 数据库 implementation C++ a_b C:\\src\\知识库\\a_b.cpp /usr/local/知识库/a_b.cpp\n';
  writeFileSync(join(pack, 'sample.md'), source);
  writeFileSync(join(pack, 'other.md'), '---\ntype: note\n---\nunrelated\n');
  return pack;
}
function recall(index: KnowledgeIndex): Readonly<Record<string, readonly (readonly [string, string] | null)[]>> {
  return Object.fromEntries(queries.map(query => {
    const keys = index.search(query, { mode: 'inspect' }).hits.map(hit => hit.document.key);
    assert.deepEqual(keys, [['demo', 'sample']], `Unexpected recall for ${query}`);
    return [query, keys];
  }));
}
function digest(pack: string): string {
  const hash = createHash('sha256');
  for (const file of readdirSync(pack).sort()) hash.update(file).update(readFileSync(join(pack, file)));
  return hash.digest('hex');
}
function run(root: string): void {
  const pack = corpus(root);
  const cacheDirectory = join(root, 'caches');
  const sources = directoryKnowledgeSource([{ packId: 'demo', directory: pack }]);
  const beforeHash = digest(pack);
  const first = openKnowledgeIndex({ cacheDirectory, sources });
  const firstOpening = first.opening;
  let expected: ReturnType<typeof recall>;
  let unchanged: ReturnType<KnowledgeIndex['refresh']>;
  try { expected = recall(first); unchanged = first.refresh(); }
  finally { first.close(); }
  assert.deepEqual(unchanged, { updated: 0, unchanged: 2, deleted: 0 });
  const fixture = new Database(join(cacheDirectory, 'knowledge-index.db'));
  try { fixture.prepare('UPDATE schema_meta SET value = ? WHERE key = ?').run('demo-old-icu', 'icu_version'); }
  finally { fixture.close(); }
  const reopened = openKnowledgeIndex({ cacheDirectory, sources });
  try {
    assert.equal(reopened.opening.rebuildReason, 'icu');
    assert.equal(reopened.opening.updated, 2);
    assert.deepEqual(recall(reopened), expected);
    assert.equal(digest(pack), beforeHash);
    console.log(JSON.stringify({ ok: true, icuVersion: process.versions.icu,
      tokenizerVersion: KNOWLEDGE_TOKENIZER_VERSION, firstOpening, unchanged,
      icuRebuild: reopened.opening, expectedHits: expected,
      sourceShaUnchanged: true, sourceDigest: beforeHash, temporaryDataOnly: true }, null, 2));
  } finally { reopened.close(); }
}
const root = mkdtempSync(join(tmpdir(), 'vane-search-demo-'));
try { run(root); }
finally { rmSync(root, { recursive: true, force: true }); }
