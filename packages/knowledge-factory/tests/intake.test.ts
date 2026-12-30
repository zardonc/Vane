import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryAnchorSource, openGraphQueryPort, openKnowledgeIndex, parseOkfBundle, parseOkfDocument } from '../src/index.js';

test('current Vane metadata is imported without rewriting the original document', () => {
  const source = '---\r\ntype: pitfall\r\nx_vane:\r\n  entry_node: true\r\n  layer: L2\r\n  relations: [{type: depends_on, target: ../Rules.md}]\r\n  x-future: retained\r\n---\r\nKeep the original body.\r\n';
  const document = parseOkfDocument({ packId: 'project', relPath: 'notes/trap.md', source });

  expect(document.console).toMatchObject({ entryNode: true, layer: 'L2', defaultInlineEligible: true,
    relations: [{ type: 'depends_on', target: { kind: 'concept', conceptId: 'Rules' } }] });
  expect(document.source).toBe(source);
  expect(document.frontmatter.x_vane).toHaveProperty('x-future', 'retained');
});

test('conflicting current and legacy extensions cannot enable default injection', () => {
  const source = '---\ntype: Rule\nx_vane: {entry_node: true, layer: L2}\nx_console: {entry_node: true, layer: L1}\n---\nOriginal rule.';
  const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source });

  expect(document.console.defaultInlineEligible).toBe(false);
  expect(document.warnings).toContainEqual(expect.objectContaining({ code: 'extension-conflict' }));
  expect(document.source).toBe(source);
  expect(document.frontmatter).toMatchObject({ x_vane: { layer: 'L2' }, x_console: { layer: 'L1' } });
});

test('scoped rules retain the new source-anchor fields and explicit shared override', () => {
  const source = `---\ntype: Rule\nx_vane:\n  applies_to: [packages/db/**, SQL_BUSY]\n  overrides: shared:Rules\n  anchors:\n    - path: src/main.ts\n      lines: [2, 4]\n      exactLfSha256: ${'a'.repeat(64)}\n      trimmedSha256: ${'b'.repeat(64)}\n      headLine: '  first'\n      tailLine: last\n---\nOriginal rule.`;
  const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source });

  expect(document.console).toMatchObject({ appliesTo: ['packages/db/**', 'SQL_BUSY'], overrides: 'shared:Rules',
    anchors: [{ path: 'src/main.ts', lines: [2, 4], sha256: 'a'.repeat(64), exactLfSha256: 'a'.repeat(64),
      trimmedSha256: 'b'.repeat(64), headLine: '  first', tailLine: 'last' }] });
  expect(document.source).toBe(source);
});

test('equivalent extensions and their non-overlapping fields are compatible', () => {
  const source = '---\ntype: Rule\nx_vane: {entry_node: true, layer: L2}\nx_console: {layer: L2, entry_node: true, relations: [{type: depends_on, target: Rules.md}]}\n---\nOriginal rule.';
  const document = parseOkfDocument({ packId: 'project', relPath: 'entry.md', source });

  expect(document.console).toMatchObject({ conflicted: false, defaultInlineEligible: true,
    relations: [{ type: 'depends_on', target: { conceptId: 'Rules' } }] });
  expect(document.warnings).toEqual([]);
});

test('a review before the last content generation remains history rather than current trust', () => {
  const source = '---\ntype: Rule\nstatus: stable\ngenerated: {by: agent, at: "2026-12-27T12:00:00Z"}\nverified: {by: "human:reviewer", at: "2026-12-26T12:00:00Z"}\n---\nChanged rule.';
  const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source });

  expect(document).toHaveProperty('trust', { tier: 'unverified', currentVerifications: [] });
  expect(document.status).toBe('stable');
  expect(document.frontmatter.verified).toMatchObject({ by: 'human:reviewer' });
  expect(document.source).toBe(source);
});

test('logical keys use NFC without changing protocol paths or merging physical documents', () => {
  const source = '---\ntype: Rule\n---\nRule.';
  const relPath = 'Rules/Cafe\u0301.md';
  const document = parseOkfDocument({ packId: 'project', relPath, source });

  expect(document.key).toEqual(['project', 'Rules/Café']);
  expect(document.relPath).toBe(relPath);
  expect(document.conceptId).toBe('Rules/Cafe\u0301');
  expect(() => parseOkfBundle({ packId: 'project', documents: [
    { relPath, source }, { relPath: 'Rules/Café.md', source },
  ] })).toThrow(/duplicate.*identity/i);
});

test('the external index retrieves NFC keys and rejects an ambiguous replacement snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-index-'));
  const source = '---\ntype: Rule\n---\nOriginal rule.';
  const documents = [{ packId: 'project', relPath: 'Cafe\u0301.md', source }];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  try {
    expect(index.getConcept(['project', 'Café'])).toMatchObject({ relPath: 'Cafe\u0301.md', source });
    documents.push({ packId: 'project', relPath: 'Café.md', source: '---\ntype: Rule\n---\nAmbiguous rule.' });
    expect(() => index.refresh()).toThrow(/duplicate.*identity/i);
    expect(index.getConcept(['project', 'Café'])?.source).toBe(source);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('extension conflicts remain unknown even when their source anchor matches', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-conflict-'));
  const sourceRoot = join(root, 'sources');
  mkdirSync(sourceRoot);
  writeFileSync(join(sourceRoot, 'code.txt'), 'hello');
  const source = '---\ntype: Rule\nx_vane: {entry_node: true, layer: L2}\nx_console:\n  layer: L1\n  anchors: [{path: code.txt, lines: [1, 1], sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824}]\n---\nRule.';
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'project', relPath: 'rule.md', source }] },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: sourceRoot }]) });
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('unknown');
    expect(index.getConcept(['project', 'rule'])?.console.defaultInlineEligible).toBe(false);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an expired date cannot hide a conflicting extension baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-expired-conflict-'));
  const source = '---\ntype: Rule\nstale_after: "2020-01-01"\nx_vane: {entry_node: true, layer: L2}\nx_console: {layer: L1}\n---\nRule.';
  const index = openKnowledgeIndex({ cacheDirectory: root,
    sources: { read: () => [{ packId: 'project', relPath: 'rule.md', source }] } });
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('unknown');
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('producer-declared machine and human trust do not come from lifecycle alone', () => {
  const cases = [
    ['type: Rule\nstatus: stable', 'unverified'],
    ['type: Rule\ngenerated: {by: agent, at: "2026-12-27"}\nverified: [{by: "process:check", at: "2026-12-27"}, {by: "human:reviewer", at: "2026-12-26"}]', 'machine-confirmed'],
    ['type: Rule\nverified: {by: "human:reviewer", at: "2026-12-27T12:00:00+01:00"}', 'human-reviewed'],
    ['type: Rule\ngenerated: {by: agent, at: "2026-02-30"}\nverified: {by: "human:reviewer", at: "2026-12-27"}', 'unverified'],
  ] as const;
  for (const [metadata, tier] of cases) {
    const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source: `---\n${metadata}\n---\nRule.` });
    expect(document.trust.tier).toBe(tier);
    expect(document.status).toBe('stable');
  }
});

test('conflicting exact and legacy anchor baselines do not enable inline injection', () => {
  const source = `---\ntype: Rule\nx_vane:\n  entry_node: true\n  anchors: [{path: src/main.ts, lines: [1, 1], exactLfSha256: ${'a'.repeat(64)}, sha256: ${'b'.repeat(64)}}]\n---\nRule.`;
  const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source });
  expect(document.console).toMatchObject({ conflicted: true, anchors: [], defaultInlineEligible: false });
  expect(document.warnings).toContainEqual(expect.objectContaining({ code: 'anchor-hash-conflict' }));
});

test('a NUL document path is rejected before it can become a knowledge identity', () => {
  expect(() => parseOkfDocument({ packId: 'project', relPath: 'rules/\0rule.md', source: '---\ntype: Rule\n---\nRule.' }))
    .toThrow(/path/i);
});

test('an NFC-equivalent physical rename refreshes one logical concept without a collision', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-rename-'));
  const source = '---\ntype: Rule\n---\nOriginal rule.';
  const documents = [{ packId: 'project', relPath: 'Cafe\u0301.md', source }];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  try {
    documents[0] = { ...documents[0]!, relPath: 'Café.md' };
    expect(index.refresh()).toMatchObject({ updated: 1 });
    expect(index.getConcept(['project', 'Café'])).toMatchObject({ relPath: 'Café.md', source });
    expect(index.refresh()).toMatchObject({ updated: 0, unchanged: 1 });
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
test('replacement references resolve NFC logical identity while retaining original protocol spelling', () => {
  const bundle = parseOkfBundle({ packId: 'project', documents: [
    { relPath: 'old.md', source: '---\ntype: Rule\nstatus: deprecated\nsuperseded_by: Caf%C3%A9.md\n---\nOld rule.' },
    { relPath: 'Cafe\u0301.md', source: '---\ntype: Rule\n---\nCurrent rule.' },
  ] });
  expect(bundle.replacements.old).toMatchObject({ state: 'resolved', target: ['project', 'Café'], chain: ['old', 'Cafe\u0301'] });
  expect(bundle.documents[1]?.relPath).toBe('Cafe\u0301.md');
  expect(bundle.replacements['Cafe\u0301']?.state).toBe('resolved');
});
test('observed content changes invalidate old declared reviews across index refresh and reopen', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-review-'));
  const metadata = '---\ntype: Rule\nverified: {by: "human:reviewer", at: "2026-12-27T12:00:00Z"}\n---\n';
  const documents = [{ packId: 'project', relPath: 'rule.md', source: metadata + 'Original rule.' }];
  const options = { cacheDirectory: join(root, 'cache'), sources: { read: () => documents } };
  let index = openKnowledgeIndex(options);
  try {
    expect(index.getConcept(['project', 'rule'])?.trust.tier).toBe('human-reviewed');
    documents[0] = { ...documents[0]!, source: metadata + 'Changed rule.' };
    index.refresh();
    expect(index.getConcept(['project', 'rule'])?.trust).toEqual({ tier: 'unverified', currentVerifications: [] });
    expect(index.search('Changed rule', { mode: 'inspect' }).hits[0]?.document.trust.tier).toBe('unverified');
    expect(index.getConcept(['project', 'rule'])?.frontmatter.verified).toHaveProperty('by', 'human:reviewer');
    index.close(); rmSync(options.cacheDirectory, { recursive: true, force: true }); index = openKnowledgeIndex(options);
    expect(index.getConcept(['project', 'rule'])?.trust.tier).toBe('unverified');
    documents[0] = { ...documents[0]!, source: documents[0]!.source.replace('12:00:00', '13:00:00') };
    index.refresh();
    expect(index.getConcept(['project', 'rule'])?.trust.tier).toBe('human-reviewed');
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
test.each(['legacy-name', 'hex-case'])('equivalent anchor extensions combine without conflict: %s', variant => {
  const hash = 'a'.repeat(64);
  const current = `[{path: code.txt, lines: [1, 1], exactLfSha256: ${hash}}]`;
  const legacy = `[{path: code.txt, lines: [1, 1], ${variant === 'legacy-name' ? 'sha256' : 'exactLfSha256'}: ${hash.toUpperCase()}}]`;
  const source = `---\ntype: Rule\nx_vane:\n  entry_node: true\n  anchors: ${current}\nx_console:\n  anchors: ${legacy}\n---\nRule.`;
  const document = parseOkfDocument({ packId: 'project', relPath: 'rule.md', source });
  expect(document.console).toMatchObject({ conflicted: false, defaultInlineEligible: true, anchors: [{ sha256: hash }] });
  expect(document.warnings).toEqual([]);
  expect(document.source).toBe(source);
});
test('graph lookup and traversal use the same NFC logical identity as the index', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-graph-'));
  const documents = [{ packId: 'project', relPath: 'Cafe\u0301.md', source: '---\ntype: Rule\n---\nRule.' }];
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => documents } });
  const graph = openGraphQueryPort({ cacheDirectory: root });
  try {
    expect(index.getConcept(['project', 'Cafe\u0301'])?.key).toEqual(['project', 'Café']);
    expect(graph.getNode(['project', 'Cafe\u0301'])?.key).toEqual(['project', 'Café']);
    expect(graph.traverse(['project', 'Cafe\u0301']).nodes.map(node => node.key)).toEqual([['project', 'Café']]);
  } finally { graph.close(); index.close(); rmSync(root, { recursive: true, force: true }); }
});
