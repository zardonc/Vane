import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directoryKnowledgeSource, openKnowledgeIndex, directoryAnchorSource,
  directoryKnowledgeWriter, openGraphQueryPort } from '../index.js';

// No project argument, live Agent, or existing user corpus: only owned disposable files/cache.
const root = mkdtempSync(join(tmpdir(), 'vane-demo-freshness-'));
const pack = join(root, 'pack'), source = join(root, 'source'), cacheDirectory = join(root, 'cache');
mkdirSync(pack); mkdirSync(source);
const note = '---\ntype: note\nx_console:\n  anchors:\n    - path: code.txt\n      lines: [2, 2]\n      sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824\n---\n知识 hello';
writeFileSync(join(pack, 'note.md'), note);
writeFileSync(join(source, 'code.txt'), 'before\r\nhello\r\nafter');
for (let i = 1; i <= 6; i++) writeFileSync(join(pack, `n${i}.md`),
  `---\ntype: note\nx_console:\n  relations:\n    - type: depends_on\n      target: /${i === 1 ? 'note' : `n${i - 1}`}.md\n---\n知识 chain ${i}`);
const sources = directoryKnowledgeSource([{ packId: 'demo', directory: pack }]);
const anchorSources = directoryAnchorSource([{ packId: 'demo', directory: source }]);
const disk = directoryKnowledgeWriter([{ packId: 'demo', directory: pack }]);
const replacement = '---\ntype: note\n---\nExplicit caller commit';
const writer = { ...disk, write: (packId: string, path: string, bytes: Uint8Array) => {
  if (path === 'n1.md' && Buffer.from(bytes).toString() === replacement) {
    disk.write(packId, path, Buffer.from('controlled partial write')); throw new Error('Controlled demo filesystem failure');
  }
  disk.write(packId, path, bytes);
} };
let index: ReturnType<typeof openKnowledgeIndex> | undefined;
let graph: ReturnType<typeof openGraphQueryPort> | undefined;
try {
  index = openKnowledgeIndex({ cacheDirectory, sources, anchorSources, writer });
  assert.equal(index.getFreshness(['demo', 'note'])?.state, 'fresh');
  writeFileSync(join(source, 'code.txt'), 'inserted\nbefore\nhello\nafter'); index.refresh();
  const relocated = index.getFreshness(['demo', 'note'])!;
  assert.equal(relocated.state, 'fresh'); assert.deepEqual(relocated.anchors[0]?.lines, [3, 3]);
  assert.equal(readFileSync(join(pack, 'note.md'), 'utf8'), note);
  writeFileSync(join(source, 'code.txt'), 'inserted\nbefore\nchanged\nafter'); index.refresh();
  const stale = index.getFreshness(['demo', 'note'])!.state; assert.equal(stale, 'stale');
  graph = openGraphQueryPort({ cacheDirectory });
  const traversal = graph.traverse(['demo', 'note'], { direction: 'dependents' });
  assert.equal(traversal.truncated, true); assert.deepEqual(traversal.nodes.map(n => n.key[1]), ['note', 'n1', 'n2', 'n3', 'n4', 'n5']);
  const firstBatch = index.beginWriteBatch({ packId: 'demo', paths: ['n6.md'] });
  const updating = index.getFreshness(['demo', 'n6'])!.state; assert.equal(updating, 'updating');
  const committed = index.commitWriteBatch(firstBatch, [{ path: 'n6.md', content: replacement,
    base_sha256: index.getConcept(['demo', 'n6'])!.sha256 }]);
  assert.equal(committed.status, 'committed'); assert.equal(readFileSync(join(pack, 'n6.md'), 'utf8'), replacement);
  const n1 = readFileSync(join(pack, 'n1.md'), 'utf8');
  const failedBatch = index.beginWriteBatch({ packId: 'demo', paths: ['note.md', 'n1.md'] });
  const rollback = index.commitWriteBatch(failedBatch, ['note.md', 'n1.md'].map(path => ({ path, content: replacement,
    base_sha256: index!.getConcept(['demo', path.slice(0, -3)])!.sha256 })));
  assert.equal(rollback.status, 'rolled_back');
  assert.equal(readFileSync(join(pack, 'note.md'), 'utf8'), note); assert.equal(readFileSync(join(pack, 'n1.md'), 'utf8'), n1);
  assert.equal(index.getConcept(['demo', 'note'])!.source, note);
  console.log(JSON.stringify({ ok: true, temporaryDataOnly: true, liveAgentCalls: 0,
    relocation: { state: relocated.state, lines: relocated.anchors[0]?.lines, markdownUnchanged: true },
    stale, updating, truncation: { ids: traversal.nodes.map(n => n.key[1]), notices: traversal.notices },
    commit: committed.status, rollback: rollback.status, originalsRestored: true, cacheConsistent: true,
    guarantee: 'In-process all-or-restore on failure; rollback failure retains evidence and locks',
    limit: 'No multi-file OS or power-loss atomicity' }, null, 2));
} finally { graph?.close(); index?.close(); rmSync(root, { recursive: true, force: true }); }
