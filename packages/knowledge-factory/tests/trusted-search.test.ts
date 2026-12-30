import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryAnchorSource, directoryKnowledgeWriter, type OkfDocumentInput } from '../src/index.js';
import { openLegacyIndexFixture as openKnowledgeIndex } from './fixtures/legacy-index.js';

const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vane-trusted-search-'));
  const source = join(root, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'code.txt'), 'before\nhello\nafter');
  const documents: OkfDocumentInput[] = [];
  const options = { cacheDirectory: join(root, 'cache'), sources: { read: () => documents },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: source }]) };
  return { root, source, documents, options };
}
function rule(name: string, fields = '', layer = 'L2', extension = ''): OkfDocumentInput {
  return { packId: 'project', relPath: `${name}.md`, source: `---\ntype: Rule\n${fields}x_vane:\n${extension}  layer: ${layer}\n  anchors: [{path: code.txt, lines: [2, 2], exactLfSha256: ${HELLO}}]\n---\nsafetyneedle ${name}` };
}

test('multiple exact anchor candidates stay unknown instead of guessing a cached or first match', () => {
  const f = fixture(); f.documents.push(rule('rule'));
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('fresh');
    writeFileSync(join(f.source, 'code.txt'), 'hello\nhello'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])).toMatchObject({ state: 'unknown',
      anchors: [{ state: 'unknown', candidates: 2, notice: expect.stringMatching(/ambiguous/i) }] });
    writeFileSync(join(f.source, 'code.txt'), 'hello\nx\nhello'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('unknown');
    expect(index.getConcept(['project', 'rule'])?.source).toBe(f.documents[0]?.source);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('a fresh-looking node becomes unknown when dependency recheck would exceed five hops', () => {
  const f = fixture(); f.documents.push(rule('n0'));
  for (let i = 1; i <= 6; i++) f.documents.push(rule(`n${i}`, '', 'L2',
    `  relations: [{type: depends_on, target: n${i - 1}.md}]\n`));
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.getFreshness(['project', 'n5'])?.state).toBe('fresh');
    expect(index.getFreshness(['project', 'n6'])).toMatchObject({ state: 'unknown',
      notices: expect.arrayContaining([expect.stringContaining('max_hops=5')]) });
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});
test('default retrieval admits only stable fresh L2 and explicit inspection retains exclusion reasons', () => {
  const f = fixture();
  f.documents.push(rule('a-draft', 'status: draft\n'), rule('b-deprecated', 'status: deprecated\n'),
    rule('c-L1', '', 'L1'), rule('d-L3-pending', '', 'L3'), rule('z-safe'));
  f.documents.push({ packId: 'project', relPath: 'e-no-baseline.md',
    source: '---\ntype: Rule\nx_vane: {layer: L2}\n---\nsafetyneedle unknown' });
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.search('safetyneedle', { limit: 1 }).hits.map(hit => hit.document.key)).toEqual([['project', 'z-safe']]);
    const inspected = index.search('safetyneedle', { mode: 'inspect' });
    expect(inspected.hits).toHaveLength(6);
    expect(inspected.hits.find(hit => hit.document.conceptId === 'a-draft')).toHaveProperty('exclusionReasons', ['lifecycle:draft']);
    expect(inspected.hits.find(hit => hit.document.conceptId === 'c-L1')).toHaveProperty('exclusionReasons', ['layer:L1']);
    expect(inspected.hits.find(hit => hit.document.conceptId === 'e-no-baseline')).toHaveProperty('exclusionReasons', ['freshness:unknown']);
    expect(inspected.hits.find(hit => hit.document.conceptId === 'z-safe')).toHaveProperty('exclusionReasons', []);
    writeFileSync(join(f.source, 'code.txt'), 'before\nchanged\nafter'); index.refresh();
    expect(index.search('safetyneedle').hits).toEqual([]);
    expect(index.search('safetyneedle', { mode: 'inspect' }).hits.find(hit => hit.document.conceptId === 'z-safe'))
      .toHaveProperty('exclusionReasons', ['freshness:stale']);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});
test('exact LF anchors retain indentation and blank lines while CRLF and LF are equivalent', () => {
  const f = fixture();
  // Independently hashed UTF-8 bytes of "  hello\n\nworld", without a final newline.
  const hash = 'bacedb3d0497619107c1c077f732a2f8e54cac5afadfbdcf085388efa07fbbb2';
  f.documents.push({ packId: 'project', relPath: 'rule.md', source:
    `---\ntype: Rule\nx_vane:\n  layer: L2\n  anchors: [{path: code.txt, lines: [2, 4], exactLfSha256: ${hash}, trimmedSha256: ${HELLO}}]\n---\nsafetyneedle exact` });
  writeFileSync(join(f.source, 'code.txt'), 'before\r\n  hello\r\n\r\nworld\r\nafter');
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('fresh');
    writeFileSync(join(f.source, 'code.txt'), 'before\n  hello\n\nworld\nafter'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('fresh');
    writeFileSync(join(f.source, 'code.txt'), 'before\nhello\n\nworld\nafter'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('stale');
    writeFileSync(join(f.source, 'code.txt'), 'before\n  hello\nworld\nafter'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('stale');
    expect(index.search('safetyneedle').hits).toEqual([]);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('retrieval rechecks source bytes and knowledge lifecycle without an explicit refresh', () => {
  const f = fixture(); f.documents.push(rule('rule'));
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.search('safetyneedle').hits).toHaveLength(1);
    writeFileSync(join(f.source, 'code.txt'), 'before\nchanged\nafter');
    expect(index.search('safetyneedle').hits).toEqual([]);
    expect(index.search('safetyneedle', { mode: 'inspect' }).hits[0]?.exclusionReasons).toEqual(['freshness:stale']);
    writeFileSync(join(f.source, 'code.txt'), 'before\nhello\nafter');
    f.documents[0] = rule('rule', 'status: deprecated\n');
    expect(index.search('safetyneedle').hits).toEqual([]);
    expect(index.search('safetyneedle', { mode: 'inspect' }).hits[0]?.exclusionReasons).toEqual(['lifecycle:deprecated']);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('context inventory rechecks sources and preserves the same admission reasons as retrieval', () => {
  const f = fixture();
  f.documents.push(rule('a-draft', 'status: draft\n'), rule('z-safe'));
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.search('').hits).toEqual([]);
    expect(index.inspectKnowledge().hits.map(hit=>hit.document.key)).toEqual([['project','z-safe']]);
    const inspected = index.inspectKnowledge('', {mode:'inspect'});
    expect(inspected.hits.find(hit=>hit.document.conceptId==='a-draft')?.exclusionReasons).toContain('lifecycle:draft');
    writeFileSync(join(f.source,'code.txt'),'before\nchanged\nafter');
    expect(index.inspectKnowledge().hits).toEqual([]);
    expect(index.inspectKnowledge('', {mode:'inspect'}).hits.find(hit=>hit.document.conceptId==='z-safe'))
      .toMatchObject({freshness:{state:'stale'},exclusionReasons:expect.arrayContaining(['freshness:stale'])});
  } finally { index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

test('a pinned concept can be inspected beyond the inventory limit without bypassing lifecycle checks', () => {
  const f = fixture();
  for(let i=0;i<105;i++)f.documents.push(rule(`a${String(i).padStart(3,'0')}`));
  f.documents.push(rule('z-pinned','status: draft\n'));
  const index=openKnowledgeIndex(f.options);
  try {
    const result=index.inspectKnowledge('',{mode:'inspect',keys:[['project','z-pinned']]});
    expect(result.hits.map(hit=>hit.document.key)).toEqual([['project','z-pinned']]);
    expect(result.hits[0]?.exclusionReasons).toContain('lifecycle:draft');
    expect(index.inspectKnowledge('',{keys:[['project','z-pinned']]}).hits).toEqual([]);
  } finally {index.close();rmSync(f.root,{recursive:true,force:true});}
});

test('an upstream write batch excludes dependent rules until it settles', () => {
  const f = fixture(); f.documents.push(rule('upstream'), rule('dependent', '', 'L2',
    '  relations: [{type: depends_on, target: upstream.md}]\n'));
  writeFileSync(join(f.source, 'upstream.md'), f.documents[0]!.source);
  const index = openKnowledgeIndex({ ...f.options,
    writer: directoryKnowledgeWriter([{ packId: 'project', directory: f.source }]) });
  try {
    expect(index.search('safetyneedle').hits).toHaveLength(2);
    const batch = index.beginWriteBatch({ packId: 'project', paths: ['upstream.md'] });
    expect(index.search('safetyneedle').hits).toEqual([]);
    expect(index.getFreshness(['project', 'dependent'])).toMatchObject({ state: 'updating',
      notices: expect.arrayContaining(['Upstream dependency is updating']) });
    index.abortWriteBatch(batch);
    expect(index.search('safetyneedle').hits).toHaveLength(2);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});

test('C6 trimmed-only changes stay stale and ambiguous head/tail relocation stays unknown', () => {
  const f = fixture();
  const source = `---\ntype: Rule\nx_vane:\n  layer: L2\n  anchors: [{path: code.txt, lines: [2, 4], exactLfSha256: bacedb3d0497619107c1c077f732a2f8e54cac5afadfbdcf085388efa07fbbb2, trimmedSha256: dc90a9a97b4a40a1fb0a50ec3d5a7cc2fa88129e749a43578b02fc254ce9be8a, headLine: "  hello", tailLine: world}]\n---\nRelocation evidence.`;
  f.documents.push({ packId: 'project', relPath: 'rule.md', source });
  writeFileSync(join(f.source, 'code.txt'), 'before\n  hello\n\nworld\nafter');
  const index = openKnowledgeIndex(f.options);
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('fresh');
    writeFileSync(join(f.source, 'code.txt'), 'before\nhello\n\nworld\nafter');
    expect(index.search('Relocation evidence').hits).toEqual([]);
    expect(index.getFreshness(['project', 'rule'])).toMatchObject({ state: 'stale',
      anchors: [{ notice: expect.stringContaining('format_or_indent_changed') }] });
    writeFileSync(join(f.source, 'code.txt'), 'inserted\nbefore\n  hello\n\nworld\nafter\n  hello\nchanged middle\nworld');
    expect(index.search('Relocation evidence').hits).toEqual([]);
    expect(index.getFreshness(['project', 'rule'])).toMatchObject({ state: 'unknown',
      anchors: [{ candidates: 2, notice: expect.stringMatching(/ambiguous.*head.*tail/i) }] });
    expect(index.getConcept(['project', 'rule'])?.source).toBe(source);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});
