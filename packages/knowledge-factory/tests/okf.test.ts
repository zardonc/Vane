import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseOkfDocument, parseOkfBundle } from '../src/index.js';

test('a type-only concept retains original UTF-8 source and defaults to stable with a pack-scoped key', async () => {
  const source = '---\ntype: Novel Type\n---\n你好\n';
  const root = await mkdtemp(join(tmpdir(), 'vane-okf-'));
  const path = join(root, 'revenue.md');
  try {
    await writeFile(path, source);
    const original = await readFile(path);
    const document = parseOkfDocument({ packId: 'one', relPath: 'metrics/revenue.md', source: original });
    expect(document).toMatchObject({ source, body: '你好\n', frontmatter: { type: 'Novel Type' },
      conceptId: 'metrics/revenue', key: ['one', 'metrics/revenue'], status: 'stable', warnings: [] });
    expect(document.sha256).toBe('b0e32e7118c1507e8f05584b6db759337bb15740625a20fa911e7904e3e57068');
    expect(await readFile(path)).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('unknown fields at every level preserve YAML 1.2 values and cannot be mutated through the parse result', () => {
  const source = '---\r\ntype: Reference\r\nstatus: future\r\nx-owner: {active: yes, date: 2026-12-25, count: 012, huge: 9007199254740993}\r\nsources: [{resource: /raw.md, x-proof: [kept]}]\r\n---\r\n# Original\r\n';
  const document = parseOkfDocument({ packId: 'one', relPath: 'notes.md', source });
  expect(document.source).toBe(source);
  expect(document.body).toBe('# Original\r\n');
  expect(document.frontmatter).toEqual({ type: 'Reference', status: 'future',
    'x-owner': { active: 'yes', date: '2026-12-25', count: 12, huge: 9007199254740993n },
    sources: [{ resource: '/raw.md', 'x-proof': ['kept'] }] });
  expect(Object.isFrozen(document.frontmatter['x-owner'])).toBe(true);
  expect(document.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'unknown-status' })]));
});

test('replacement and relation URI references resolve before normalization with case-sensitive pack identity', () => {
  const source = '---\ntype: Reference\nsuperseded_by: /Metrics/./Revenue.md#definition\nx_console:\n  relations:\n    - {type: depends_on, target: ../core/New%20Concept.md}\n    - {type: derived_from, target: next.md}\n---\n';
  const document = parseOkfDocument({ packId: 'one', relPath: 'metrics/old.md', source });
  expect(document.supersededBy).toEqual({ kind: 'concept', conceptId: 'Metrics/Revenue', reference: '/Metrics/./Revenue.md#definition' });
  expect(document.console.relations).toMatchObject([
    { type: 'depends_on', target: { kind: 'concept', conceptId: 'core/New Concept' } },
    { type: 'derived_from', target: { kind: 'concept', conceptId: 'metrics/next' } },
  ]);
  expect(document.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'superseded-non-deprecated' })]));
});

test('entry-node UTF-8 budget and inclusive source anchors are parsed without truncation or invented fields', () => {
  const body = '汉'.repeat(1366);
  const source = `---\ntype: Reference\nx_console:\n  entry_node: true\n  layer: L2\n  anchors:\n    - {path: src/main.ts, lines: [2, 4], sha256: ${'a'.repeat(64)}}\n  x-future: kept\n---\n${body}`;
  const document = parseOkfDocument({ packId: 'one', relPath: 'entry.md', source });
  expect(document.body).toBe(body);
  expect(document.console).toMatchObject({ entryNode: true, layer: 'L2', bodyBytes: 4098, defaultInlineEligible: false,
    anchors: [{ path: 'src/main.ts', lines: [2, 4], sha256: 'a'.repeat(64) }] });
  expect(document.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'entry-node-budget-exceeded' })]));
  expect(document.frontmatter.x_console).toHaveProperty('x-future', 'kept');
  const small = parseOkfDocument({ packId: 'one', relPath: 'entry.md', source: source.replace(body, 'x'.repeat(4096)) });
  expect(small.console.defaultInlineEligible).toBe(true);
});

test('two packs with identical paths keep distinct keys and replacement chains resolve within their own pack', () => {
  const documents = [
    { relPath: 'metrics/old.md', source: '---\ntype: Metric\nstatus: deprecated\nsuperseded_by: next.md\n---\nold' },
    { relPath: 'metrics/next.md', source: '---\ntype: Metric\nstatus: deprecated\nsuperseded_by: /Current.md\n---\nnext' },
    { relPath: 'Current.md', source: '---\ntype: Metric\n---\ncurrent' },
    { relPath: 'current.md', source: '---\ntype: Metric\n---\nlowercase distinct' },
  ];
  const one = parseOkfBundle({ packId: 'one', documents });
  const two = parseOkfBundle({ packId: 'two', documents });
  expect(one.documents[0]?.key).toEqual(['one', 'metrics/old']);
  expect(two.documents[0]?.key).toEqual(['two', 'metrics/old']);
  expect(one.replacements['metrics/old']).toEqual({ state: 'resolved', chain: ['metrics/old', 'metrics/next', 'Current'], target: ['one', 'Current'] });
  expect(two.replacements['metrics/old'].target).toEqual(['two', 'Current']);
  expect(one.replacements.current.target).toEqual(['one', 'current']);
  expect(documents[0]?.source).toBe('---\ntype: Metric\nstatus: deprecated\nsuperseded_by: next.md\n---\nold');
});

test('malformed or non-core YAML is rejected without evaluating code; reserved and nonconcept files stay nonconcepts', () => {
  const parse = (source: string, relPath = 'note.md') => parseOkfDocument({ packId: 'one', relPath, source });
  for (const source of ['---\ntype: Metric\ntype: Reference\n---\n', '---\n- Metric\n---\n',
    '---\ntype: !custom Metric\n---\n', '---javascript\n({type: "Metric"})\n---\n', '---\ntype: Metric\n--- trailing\n']) {
    expect(() => parse(source)).toThrow();
  }
  expect(parse('---\ntitle: Ordinary Markdown\n---\n').conceptId).toBeNull();
  expect(parse('plain Markdown').conceptId).toBeNull();
  for (const path of ['index.md', 'nested/log.md', '.hidden/note.md', 'asset.txt']) {
    expect(parse('---\ntype: Metric\n---\n', path).conceptId).toBeNull();
  }
  expect(() => parse('---\ntype: Metric\n---\n', '../outside.md')).toThrow();
});

test('encoded traversal and external replacements never become local concepts; cycles and missing chains report explicit outcomes', () => {
  const parse = (target: string) => parseOkfDocument({ packId: 'one', relPath: 'old.md',
    source: `---\ntype: Reference\nstatus: deprecated\nsuperseded_by: ${JSON.stringify(target)}\n---\n` });
  for (const target of ['../outside.md', '%2e%2e/outside.md', 'https://example.invalid/new.md', '//example.invalid/new.md']) {
    expect(parse(target).supersededBy?.kind).toBe('external');
  }
  expect(parse('new%20name.md').supersededBy).toMatchObject({ kind: 'concept', conceptId: 'new name' });
  const bundle = parseOkfBundle({ packId: 'one', documents: [
    { relPath: 'a.md', source: '---\ntype: Reference\nstatus: deprecated\nsuperseded_by: b.md\n---\n' },
    { relPath: 'b.md', source: '---\ntype: Reference\nstatus: deprecated\nsuperseded_by: a.md\n---\n' },
    { relPath: 'missing.md', source: '---\ntype: Reference\nstatus: deprecated\nsuperseded_by: gone.md\n---\n' },
  ] });
  expect(bundle.replacements.a).toMatchObject({ state: 'cycle', target: null, chain: ['a', 'b', 'a'] });
  expect(bundle.replacements.missing).toMatchObject({ state: 'missing', target: null, chain: ['missing', 'gone'] });
});

test('invalid extension entries remain in original metadata and nonconcept entry nodes cannot be injected', () => {
  const source = '---\ntitle: Not a concept\nx_console:\n  entry_node: true\n  layer: future-layer\n  relations: [{type: unsupported, target: next.md}]\n  anchors: [{path: src/main.ts, lines: [0, 2], sha256: bad}]\n---\nbody';
  const document = parseOkfDocument({ packId: 'one', relPath: 'note.md', source });
  expect(document.console).toMatchObject({ defaultInlineEligible: false, layer: 'future-layer', relations: [], anchors: [] });
  expect(document.frontmatter.x_console).toMatchObject({ relations: [{ type: 'unsupported', target: 'next.md' }],
    anchors: [{ path: 'src/main.ts', lines: [0, 2], sha256: 'bad' }] });
  expect(document.warnings.map(warning => warning.code)).toEqual(expect.arrayContaining(['invalid-relation', 'invalid-anchor']));
});
