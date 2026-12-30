import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryKnowledgeSource, openKnowledgeIndex, parseOkfDocument } from '../src/index.js';

test('directory snapshots preserve UTF-8 punctuation, replacement characters and CRLF while rejecting malformed bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-source-encoding-'));
  const pack = join(root, 'pack'); mkdirSync(pack);
  const source = '---\r\ntype: Rule\r\nx_vane: {layer: L2}\r\n---\r\n知识 😀 � C++ a_b\r\n';
  writeFileSync(join(pack, 'rule.md'), source);
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: directoryKnowledgeSource([{ packId: 'project', directory: pack }]) });
  try {
    expect(index.getConcept(['project', 'rule'])?.source).toBe(source);
    expect(index.search('C++', { mode: 'inspect' }).hits[0]?.document.source).toBe(source);
    writeFileSync(join(pack, 'rule.md'), Buffer.from([0xff, 0xfe]));
    expect(() => index.refresh()).toThrow();
    expect(() => index.search('C++')).toThrow();
    expect(index.search('C++', { mode: 'inspect' }).hits[0]).toMatchObject({ document: { source },
      exclusionReasons: expect.arrayContaining(['source:unavailable']) });
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('string sources accept complete Unicode pairs and reject lone surrogates without rewriting text', () => {
  const source = '---\ntype: Rule\n---\n知识 😀 �';
  expect(parseOkfDocument({ packId: 'p', relPath: 'rule.md', source }).source).toBe(source);
  for (const invalid of ['\ud800', '\udc00', '\ud800\ud800', '\udc00\ud800']) {
    expect(() => parseOkfDocument({ packId: 'p', relPath: 'rule.md', source: source + invalid })).toThrow(/valid UTF-8/);
  }
});
