import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync, linkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryKnowledgeSource, directoryAnchorSource, openGraphQueryPort, directoryKnowledgeWriter, hashAnchorLines } from '../src/index.js';
import { openLegacyIndexFixture as openKnowledgeIndex } from './fixtures/legacy-index.js';

// Known SHA-256 of UTF-8 "hello", independently specified, with no final newline.
const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vane-freshness-'));
  const pack = join(root, 'pack'); const source = join(root, 'source');
  mkdirSync(pack); mkdirSync(source);
  const note = `---\ntype: note\nx_console:\n  anchors:\n    - path: code.txt\n      lines: [2, 2]\n      sha256: ${HELLO}\n---\n知识 anchor`;
  writeFileSync(join(pack, 'note.md'), note);
  writeFileSync(join(source, 'code.txt'), 'before\r\nhello\r\nafter\r\n');
  const sources = directoryKnowledgeSource([{ packId: 'p', directory: pack }]);
  const options = { cacheDirectory: join(root, 'cache'), sources,
    anchorSources: directoryAnchorSource([{ packId: 'p', directory: source }]) };
  return { root, pack, source, note, options };
}

test('content anchors relocate inclusive cached lines and keep authoritative Markdown unchanged', () => {
  const f = fixture();
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex(f.options);
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'fresh', anchors: [{ state: 'fresh', lines: [2, 2] }] });
    writeFileSync(join(f.source, 'code.txt'), 'inserted\nbefore\nhello\nafter\n');
    index.refresh();
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'fresh', anchors: [{ state: 'fresh', lines: [3, 3], relocated: true }] });
    expect(index.search('anchor', { mode: 'inspect' }).hits[0]?.freshness.state).toBe('fresh');
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    index.close(); index = openKnowledgeIndex(f.options);
    expect(index.getFreshness(['p', 'note'])?.anchors[0]?.lines).toEqual([3, 3]);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('readonly SQLite graph propagates stale dependencies cycle-safely and truncates a six-hop chain at five', () => {
  const f = fixture();
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  let graph: ReturnType<typeof openGraphQueryPort> | undefined;
  try {
    for (let i = 1; i <= 6; i++) writeFileSync(join(f.pack, `n${i}.md`),
      `---\ntype: note\nx_console:\n  relations:\n    - type: ${i % 2 ? 'derived_from' : 'depends_on'}\n      target: /${i === 1 ? 'note' : `n${i - 1}`}.md\n---\nchain ${i}`);
    writeFileSync(join(f.pack, 'cycle.md'), '---\ntype: note\nx_console:\n  relations:\n    - type: depends_on\n      target: /note.md\n    - type: depends_on\n      target: /cycle.md\n---\ncycle');
    index = openKnowledgeIndex(f.options);
    graph = openGraphQueryPort({ cacheDirectory: f.options.cacheDirectory });
    writeFileSync(join(f.source, 'code.txt'), 'before\nchanged\nafter');
    index.refresh();
    expect(index.getFreshness(['p', 'note'])?.state).toBe('stale');
    expect(index.getFreshness(['p', 'n5'])?.state).toBe('stale');
    expect(index.getFreshness(['p', 'n6'])).toMatchObject({ state: 'unknown', notices: expect.arrayContaining([expect.stringContaining('max_hops=5')]) });
    expect(index.getFreshness(['p', 'cycle'])?.state).toBe('stale');
    const traversal = graph.traverse(['p', 'note'], { direction: 'dependents' });
    expect(traversal.nodes.map(n => n.key[1])).toEqual(['note', 'cycle', 'n1', 'n2', 'n3', 'n4', 'n5']);
    expect(traversal).toMatchObject({ truncated: true, notices: [expect.stringContaining('max_hops=5')] });
    rmSync(f.source, { recursive: true }); // Queries retain cached evidence and never read source files.
    expect(graph.getNode(['p', 'n5'])?.freshness.state).toBe('stale');
    expect(graph.getNode(['P', 'n5'])).toBeNull();
    expect(graph.getNode(['p', 'N5'])).toBeNull();
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
  } finally { graph?.close(); index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});


test('explicit scoped batch marks updating and commits only caller documents with optimistic base_sha256', () => {
  const f = fixture();
  const untouched = '---\ntype: note\ncustom: keep\n---\nuntouched';
  writeFileSync(join(f.pack, 'untouched.md'), untouched);
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer: directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]) });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md'] });
    expect(index.getFreshness(['p', 'note'])?.state).toBe('updating');
    index.refresh();
    expect(index.getFreshness(['p', 'note'])?.state).toBe('updating');
    expect(() => index!.beginWriteBatch({ packId: 'p', paths: ['note.md'] })).toThrow(/overlap|locked/i);
    const content = '---\ntype: note\ncustom: caller\n---\ncommitted';
    expect(index.commitWriteBatch(batch, [{ path: 'note.md', content, base_sha256: index.getConcept(['p', 'note'])!.sha256 }])).toMatchObject({ status: 'committed', written: ['note.md'] });
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(content);
    expect(index.search('committed', { mode: 'inspect' }).hits[0]?.freshness.state).toBe('unknown');
    expect(readFileSync(join(f.pack, 'untouched.md'), 'utf8')).toBe(untouched);
    expect(index.getConcept(['p', 'untouched'])?.source).toBe(untouched);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});


test('a real filesystem commit failure restores every attempted original and leaves cache/source consistent', () => {
  const f = fixture();
  const original2 = '---\r\ntype: note\r\n---\r\nsecond original\r\n';
  writeFileSync(join(f.pack, 'second.md'), original2);
  const disk = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
  const replacement = '---\ntype: note\n---\nreplacement';
  const writer = { ...disk, write: (packId: string, path: string, content: Uint8Array) => {
    if (path === 'second.md' && Buffer.from(content).toString() === replacement) {
      disk.write(packId, path, Buffer.from('partial failed write')); // Actual partial write at the public filesystem boundary.
      throw new Error('controlled filesystem failure');
    }
    disk.write(packId, path, content);
  } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md', 'second.md'] });
    const result = index.commitWriteBatch(batch, ['note.md', 'second.md'].map(path => ({ path,
      content: replacement, base_sha256: index!.getConcept(['p', path.slice(0, -3)])!.sha256 })));
    expect(result.status).toBe('rolled_back');
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    expect(readFileSync(join(f.pack, 'second.md'), 'utf8')).toBe(original2);
    expect(index.getConcept(['p', 'note'])?.source).toBe(f.note);
    expect(index.getConcept(['p', 'second'])?.source).toBe(original2);
    expect(index.search('replacement', { mode: 'inspect' }).hits).toEqual([]);
    expect(index.getFreshness(['p', 'note'])?.state).toBe('fresh');
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('T07 real 5000 bilingual documents full incremental source path completes within 1000ms', () => {
  const f = fixture();
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    // 4999 bilingual files plus the anchored note: exact 5000 real Markdown files.
    for (let i = 1; i < 5000; i++) writeFileSync(join(f.pack, `doc-${i}.md`),
      `---\ntype: note\n---\n知识文档 ${i} bilingual knowledge document with retrieval evidence`);
    index = openKnowledgeIndex(f.options); // Initial population intentionally outside measurement.
    expect(index.opening.updated).toBe(5000);
    writeFileSync(join(f.pack, 'doc-2500.md'), '---\ntype: note\n---\n更新知识 incrementaldelta');
    writeFileSync(join(f.source, 'code.txt'), 'new line\nbefore\nhello\nafter');
    const start = performance.now();
    const update = index.refresh(); // Includes full directory discovery/read, hashes, parse, index and anchor/graph refresh.
    const elapsed = performance.now() - start;
    process.stdout.write(`T07_INCREMENTAL_MS=${elapsed.toFixed(3)} DOCUMENTS=5000 DELTA=1_AND_ANCHOR_RELOCATION\n`);
    expect(update).toEqual({ updated: 1, unchanged: 4999, deleted: 0 });
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'fresh', anchors: [{ lines: [3, 3] }] });
    expect(index.search('incrementaldelta', { mode: 'inspect' }).hits[0]?.document.key).toEqual(['p', 'doc-2500']);
    expect(elapsed).toBeLessThanOrEqual(1000);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('missing source/baseline and ambiguous anchor locations remain explicitly unknown', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    writeFileSync(join(f.pack, 'no-baseline.md'), '---\ntype: note\n---\nunknown');
    index = openKnowledgeIndex(f.options);
    expect(index.getFreshness(['p', 'no-baseline'])).toMatchObject({ state: 'unknown', notices: ['No anchor validation baseline'] });
    writeFileSync(join(f.source, 'code.txt'), 'hello\nhello\n');
    index.refresh();
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'unknown', anchors: [{ state: 'unknown', lines: [2, 2], candidates: 2, notice: expect.stringContaining('Ambiguous') }] });
    writeFileSync(join(f.source, 'code.txt'), 'hello\nx\nhello');
    index.refresh();
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'unknown', anchors: [{ state: 'unknown', candidates: 2 }] });
    rmSync(join(f.source, 'code.txt'));
    index.refresh();
    expect(index.getFreshness(['p', 'note'])).toMatchObject({ state: 'unknown', anchors: [{ state: 'unknown' }] });
    expect(index.getFreshness(['p', 'missing'])).toBeNull();
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('base hash conflict performs zero source writes, clears updating, and preserves concurrent content', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer: directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]) });
    const base = index.getConcept(['p', 'note'])!.sha256;
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md'] });
    const concurrent = '---\ntype: note\n---\nconcurrent';
    writeFileSync(join(f.pack, 'note.md'), concurrent);
    expect(index.commitWriteBatch(batch, [{ path: 'note.md', content: f.note, base_sha256: base }])).toMatchObject({ status: 'conflict', written: [] });
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(concurrent);
    expect(index.getConcept(['p', 'note'])?.source).toBe(concurrent);
    expect(index.getFreshness(['p', 'note'])?.state).toBe('unknown');
    const retry = index.beginWriteBatch({ packId: 'p', paths: ['note.md'] });
    index.abortWriteBatch(retry);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('batch subset commits create a new document without rewriting other scoped or untargeted files', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer: directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]) });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['new.md', 'note.md'] });
    const content = '---\ntype: note\n---\nnew caller knowledge';
    expect(index.commitWriteBatch(batch, [{ path: 'new.md', content, base_sha256: null }])).toMatchObject({ status: 'committed', written: ['new.md'] });
    expect(index.getConcept(['p', 'new'])?.source).toBe(content);
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    expect(index.getFreshness(['p', 'note'])?.state).toBe('fresh');
    const upper = index.beginWriteBatch({ packId: 'p', paths: ['note.md'] });
    expect(index.commitWriteBatch(upper, [{ path: 'note.md', content: f.note,
      base_sha256: index.getConcept(['p', 'note'])!.sha256.toUpperCase() }]).status).toBe('committed');
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('rollback failure returns retained recoverable originals and keeps scope locked across connections/reopen', () => {
  const f = fixture(); const second = '---\ntype: note\n---\nsecond';
  writeFileSync(join(f.pack, 'second.md'), second);
  const disk = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
  const replacement = '---\ntype: note\n---\nreplacement';
  const writer = { ...disk, write: (pack: string, path: string, bytes: Uint8Array) => {
    const content = Buffer.from(bytes).toString('utf8');
    if (path === 'second.md' && content === replacement) throw new Error('commit failure');
    if (path === 'note.md' && content === f.note) throw new Error('rollback failure');
    disk.write(pack, path, bytes);
  } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  let other: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer });
    other = openKnowledgeIndex({ ...f.options, writer: disk });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md', 'second.md'] });
    expect(() => other!.beginWriteBatch({ packId: 'p', paths: ['note.md'] })).toThrow(/locked/);
    expect(other.getFreshness(['p', 'note'])?.state).toBe('updating');
    const result = index.commitWriteBatch(batch, ['note.md', 'second.md'].map(path => ({ path, content: replacement,
      base_sha256: index!.getConcept(['p', path.slice(0, -3)])!.sha256 })));
    expect(result).toMatchObject({ status: 'recovery_required', error: expect.stringContaining('rollback failed'), evidenceDirectory: expect.any(String) });
    expect(readFileSync(join(result.evidenceDirectory!, '0.original'), 'utf8')).toBe(f.note);
    expect(index.getWriteBatchResult(batch.id)).toEqual(result);
    expect(index.getFreshness(['p', 'note'])?.state).toBe('updating');
    index.close(); other.close(); other = undefined;
    rmSync(f.options.cacheDirectory, { recursive: true, force: true });
    index = openKnowledgeIndex({ ...f.options, writer: disk });
    expect(() => index!.beginWriteBatch({ packId: 'p', paths: ['note.md'] })).toThrow(/locked/);
    expect(index.getWriteBatchResult(batch.id)?.status).toBe('recovery_required');
    expect(readFileSync(join(result.evidenceDirectory!, '0.original'), 'utf8')).toBe(f.note);
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(replacement);
  } finally { other?.close(); index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('line-range hash uses UTF-8 LF joined inclusive lines without adding a final newline', () => {
  expect(hashAnchorLines('prefix\r\nhello\r\nworld\r\nsuffix\r\n', [2, 3]))
    .toBe('26c60a61d01db5836ca70fefd44a6a016620413c8ef5f259a6c5612d4f79d3b8');
  expect(hashAnchorLines('hello\n', [1, 1])).toBe(HELLO);
  expect(() => hashAnchorLines('hello', [0, 1])).toThrow(RangeError);
  expect(() => hashAnchorLines('hello', [1, 2])).toThrow(RangeError);
});

test('all caller documents validate before writing and rejected scope/hash/YAML leave originals unchanged', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer: directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]) });
    expect(() => index!.beginWriteBatch({ packId: 'p', paths: ['../outside.md'] })).toThrow(/bounded|outside/);
    if (process.platform === 'win32') expect(() => index!.beginWriteBatch({ packId: 'p', paths: ['note.md', 'NOTE.md'] })).toThrow(/case|overlap|source/i);
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md', 'new.md'] });
    const good = { path: 'note.md', content: '---\ntype: note\n---\nnew', base_sha256: index.getConcept(['p', 'note'])!.sha256 };
    expect(() => index!.commitWriteBatch(batch, [good, { path: 'new.md', content: '---\ntype: [\n---\nbad', base_sha256: null }])).toThrow();
    expect(() => index!.commitWriteBatch(batch, [{ ...good, path: 'outside.md' }])).toThrow(/scope/);
    expect(() => index!.commitWriteBatch(batch, [{ ...good, base_sha256: 'invalid' }])).toThrow(/base_sha256/);
    expect(() => index!.commitWriteBatch(batch, [{ path: 'new.md', content: good.content } as typeof good])).toThrow(/base_sha256/);
    expect(() => index!.commitWriteBatch(batch, [good, good])).toThrow(/duplicated/);
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    expect(index.getConcept(['p', 'note'])?.source).toBe(f.note);
    expect(index.abortWriteBatch(batch).status).toBe('aborted');
    expect(index.getFreshness(['p', 'note'])?.state).toBe('fresh');
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('bounded anchor adapters reject escapes and symlink aliases without modifying source', () => {
  const f = fixture();
  try {
    const source = f.options.anchorSources;
    expect(() => source.read('p', '../pack/note.md')).toThrow(/bounded/);
    expect(source.read('p', 'CODE.txt')).toBeNull();
    const alias = join(f.source, 'escape');
    symlinkSync(f.pack, alias, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => source.read('p', 'escape/note.md')).toThrow(/escapes/);
    expect(() => openKnowledgeIndex({ ...f.options, cacheDirectory: join(f.source, 'cache') })).toThrow(/outside/);
    const writer = directoryKnowledgeWriter([{ packId: 'p', directory: f.source }]);
    expect(() => writer.write('p', 'escape/note.md', Buffer.from('forbidden'))).toThrow(/symbolic/);
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed second write removes newly created first document during rollback', () => {
  const f = fixture(); const disk = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
  const replacement = '---\ntype: note\n---\nreplacement';
  const writer = { ...disk, write: (pack: string, path: string, content: Uint8Array) => {
    if (path === 'note.md' && Buffer.from(content).toString() === replacement) throw new Error('second write failure');
    disk.write(pack, path, content);
  } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['new.md', 'note.md'] });
    expect(index.commitWriteBatch(batch, [{ path: 'new.md', content: replacement, base_sha256: null },
      { path: 'note.md', content: replacement, base_sha256: index.getConcept(['p', 'note'])!.sha256 }]).status).toBe('rolled_back');
    expect(existsSync(join(f.pack, 'new.md'))).toBe(false);
    expect(index.getConcept(['p', 'new'])).toBeNull();
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});


test('writer rejects Windows device/alternate-stream paths and baseline-less producer freshness cannot override derived state', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    const writer = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
    expect(() => writer.pathKey('p', 'note:stream.md')).toThrow(/path|bounded|stream/i);
    expect(() => writer.pathKey('p', 'CON.md')).toThrow(/path|device|bounded/i);
    writeFileSync(join(f.pack, 'producer.md'), '---\ntype: note\nfreshness: fresh\nx_console:\n  freshness: fresh\n---\nproducer');
    index = openKnowledgeIndex(f.options);
    expect(index.getFreshness(['p', 'producer'])?.state).toBe('unknown');
    expect(index.getConcept(['p', 'producer'])?.frontmatter.freshness).toBe('fresh');
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('explicit writer refuses hard-linked document aliases so unrelated paths cannot be rewritten', () => {
  const f = fixture();
  try {
    linkSync(join(f.pack, 'note.md'), join(f.root, 'outside.md'));
    const writer = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
    expect(() => writer.write('p', 'note.md', Buffer.from('forbidden'))).toThrow(/link|alias/i);
    expect(readFileSync(join(f.root, 'outside.md'), 'utf8')).toBe(f.note);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});


test('source changes during commit are conflicts or rollback, never a successful divergent cache', () => {
  const f = fixture(); const second = '---\ntype: note\n---\nsecond';
  writeFileSync(join(f.pack, 'second.md'), second);
  const disk = directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]);
  const replacement = '---\ntype: note\n---\nreplacement';
  const writer = { ...disk, write: (pack: string, path: string, bytes: Uint8Array) => {
    disk.write(pack, path, bytes);
    if (path === 'second.md' && Buffer.from(bytes).toString() === replacement) disk.write(pack, 'note.md', Buffer.from('unexpected concurrent change'));
  } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer });
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md', 'second.md'] });
    const result = index.commitWriteBatch(batch, ['note.md', 'second.md'].map(path => ({ path, content: replacement,
      base_sha256: index!.getConcept(['p', path.slice(0, -3)])!.sha256 })));
    expect(result.status).toBe('rolled_back');
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    expect(index.getConcept(['p', 'note'])?.source).toBe(f.note);
    expect(readFileSync(join(f.pack, 'second.md'), 'utf8')).toBe(second);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('graph identities and stale propagation never cross two actual mounted packs with the same concept paths', () => {
  const f = fixture(); const otherPack = join(f.root, 'other-pack'), otherSource = join(f.root, 'other-source');
  mkdirSync(otherPack); mkdirSync(otherSource);
  writeFileSync(join(otherPack, 'note.md'), f.note);
  writeFileSync(join(otherSource, 'code.txt'), 'before\nhello\nafter');
  const dependency = '---\ntype: note\nx_console:\n  relations:\n    - type: derived_from\n      target: /note.md\n---\ndependent';
  writeFileSync(join(f.pack, 'dependent.md'), dependency); writeFileSync(join(otherPack, 'dependent.md'), dependency);
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  let graph: ReturnType<typeof openGraphQueryPort> | undefined;
  try {
    index = openKnowledgeIndex({ cacheDirectory: f.options.cacheDirectory,
      sources: directoryKnowledgeSource([{ packId: 'p', directory: f.pack }, { packId: 'P', directory: otherPack }]),
      anchorSources: directoryAnchorSource([{ packId: 'p', directory: f.source }, { packId: 'P', directory: otherSource }]) });
    graph = openGraphQueryPort({ cacheDirectory: f.options.cacheDirectory });
    writeFileSync(join(f.source, 'code.txt'), 'before\nchanged\nafter'); index.refresh();
    expect(graph.getNode(['p', 'dependent'])?.freshness.state).toBe('stale');
    expect(graph.getNode(['P', 'note'])?.freshness.state).toBe('fresh');
    expect(graph.getNode(['P', 'dependent'])?.freshness.state).toBe('unknown'); // No own anchor baseline.
    expect(graph.traverse(['P', 'note'], { direction: 'dependents' }).nodes.map(n => n.key))
      .toEqual([['P', 'note'], ['P', 'dependent']]);
    expect(graph.traverse(['P', 'missing']).nodes).toEqual([]);
    expect(() => graph!.traverse(['p', 'note'], { max_hops: -1 })).toThrow(RangeError);
    expect(graph.traverse(['p', 'note'], { direction: 'dependents', max_hops: 0 })).toMatchObject({ truncated: true });
  } finally { graph?.close(); index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('external batch staging refuses a preserved-directory symlink into authoritative knowledge sources', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex({ ...f.options, writer: directoryKnowledgeWriter([{ packId: 'p', directory: f.pack }]) });
    symlinkSync(f.pack, join(f.root, 'cache.preserved', 'write-batches'), process.platform === 'win32' ? 'junction' : 'dir');
    const batch = index.beginWriteBatch({ packId: 'p', paths: ['note.md'] });
    expect(() => index!.commitWriteBatch(batch, [{ path: 'note.md', content: f.note,
      base_sha256: index!.getConcept(['p', 'note'])!.sha256 }])).toThrow(/cache|outside|staging/i);
    expect(readdirSync(f.pack)).toEqual(['note.md']);
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
    index.abortWriteBatch(batch);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});


test('optional stale_after expiry and invalid dates respect ADR-0002 without extra producer fields', () => {
  const f = fixture(); let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    for (const [name, deadline] of [['expired', '2000-01-01'], ['offset-expired', '2000-01-01T01:00:00+01:00'],
      ['invalid', '2030-02-30'], ['unqualified', '2030-01-01T00:00:00'], ['future', '9999-12-31']] as const) {
      writeFileSync(join(f.pack, `${name}.md`), f.note.replace('type: note', `type: note\nstale_after: ${deadline}`));
    }
    index = openKnowledgeIndex(f.options);
    expect(index.getFreshness(['p', 'expired'])).toMatchObject({ state: 'stale', notices: expect.arrayContaining(['stale_after deadline has expired']) });
    expect(index.getFreshness(['p', 'offset-expired'])?.state).toBe('stale');
    expect(index.getFreshness(['p', 'invalid'])).toMatchObject({ state: 'unknown', notices: expect.arrayContaining(['Invalid stale_after deadline']) });
    expect(index.getFreshness(['p', 'unqualified'])?.state).toBe('unknown');
    expect(index.getFreshness(['p', 'future'])?.state).toBe('fresh');
    expect(readFileSync(join(f.pack, 'note.md'), 'utf8')).toBe(f.note);
  } finally { index?.close(); rmSync(f.root, { recursive: true, force: true }); }
});
