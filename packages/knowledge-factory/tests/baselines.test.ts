import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryAnchorSource, openKnowledgeIndex, type KnowledgeContentConfirmation, type KnowledgeMountConfirmation, type KnowledgeDependency } from '../src/index.js';

const context = { workspaceId: 'workspace-A', sourceVersion: 'version-A', environmentDigest: 'environment-A' };

test('an unanchored rule needs an external content confirmation and current declared dependencies', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-content-baseline-'));
  const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot);
  writeFileSync(join(sourceRoot, 'code.txt'), 'original source');
  const source = '---\ntype: Rule\nx_vane: {layer: L2}\nverified: {by: "human:reviewer", at: "2026-12-27"}\n---\nBaseline rule.';
  const receipts: KnowledgeContentConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'project', relPath: 'rule.md', source }] },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: sourceRoot }]),
    evidence: { context, read: () => ({ contents: receipts, mounts: [] }), environment: () => null } });
  try {
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('unknown');
    receipts.push({ approvalRef: 'approval:rule-v1', key: ['project', 'rule'], context,
      sha256: index.getConcept(['project', 'rule'])!.sha256,
      dependencies: [{ kind: 'source', packId: 'project', path: 'code.txt', sha256: createHash('sha256').update('original source').digest('hex') }] });
    index.refresh();
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('fresh');
    expect(index.search('Baseline rule').hits).toHaveLength(1);
    expect(index.getConcept(['project', 'rule'])?.trust.tier).toBe('human-reviewed');
    writeFileSync(join(sourceRoot, 'code.txt'), 'changed source'); index.refresh();
    expect(index.getFreshness(['project', 'rule'])).toMatchObject({ state: 'stale',
      notices: expect.arrayContaining([expect.stringMatching(/dependency.*changed/i)]) });
    expect(index.search('Baseline rule').hits).toEqual([]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('pitfall baselines require applicable source and environment evidence and remain context-specific', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-pitfall-baseline-'));
  const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot);
  writeFileSync(join(sourceRoot, 'code.txt'), 'applicable source');
  const activeContext = { ...context };
  let environment = createHash('sha256').update('tool profile A').digest('hex');
  const dependencies: KnowledgeDependency[] = [];
  const source = '---\ntype: pitfall\nx_vane: {layer: L2, applies_to: [code.txt, tool]}\n---\nApplicable pitfall.';
  const receipts: KnowledgeContentConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'project', relPath: 'trap.md', source }] },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: sourceRoot }]),
    evidence: { context: activeContext, read: () => ({ contents: receipts }), environment: () => environment } });
  try {
    receipts.push({ key: ['project', 'trap'], approvalRef: 'approval:pitfall', context: { ...context },
      sha256: index.getConcept(['project', 'trap'])!.sha256, dependencies });
    index.refresh();
    expect(index.getFreshness(['project', 'trap'])?.state).toBe('unknown');
    dependencies.push({ kind: 'source', packId: 'project', path: 'code.txt',
      sha256: createHash('sha256').update('applicable source').digest('hex') }, { kind: 'environment', name: 'tool', sha256: environment });
    index.refresh();
    expect(index.getFreshness(['project', 'trap'])?.state).toBe('fresh');
    expect(index.getConcept(['project', 'trap'])?.trust.tier).toBe('unverified');
    environment = createHash('sha256').update('tool profile B').digest('hex'); index.refresh();
    expect(index.getFreshness(['project', 'trap'])?.state).toBe('stale');
    activeContext.sourceVersion = 'version-B'; index.refresh();
    expect(index.getFreshness(['project', 'trap'])?.state).toBe('unknown');
    expect(index.search('Applicable pitfall').hits).toEqual([]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an eligible project override suppresses a shared default even when its text does not match the query', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-shared-override-'));
  const documents = [
    { packId: 'shared', relPath: 'rule.md', source: '---\ntype: Rule\nx_vane: {layer: L3}\n---\nShared old guideline.' },
    { packId: 'other', relPath: 'rule.md', source: '---\ntype: Rule\nx_vane: {layer: L3}\n---\nShared old guideline.' },
    { packId: 'project', relPath: 'rule.md', source: '---\ntype: Rule\nx_vane: {layer: L2, overrides: "shared:rule"}\n---\nProject new policy.' },
  ];
  const contents: KnowledgeContentConfirmation[] = [];
  const mounts: KnowledgeMountConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'), sources: { read: () => documents },
    evidence: { context, read: () => ({ contents, mounts }) } });
  try {
    for (const packId of ['shared', 'other']) mounts.push({ approvalRef: `approval:${packId}`, context,
      snapshot: index.previewMount(packId).snapshot, dependencies: [] });
    contents.push({ key: ['project', 'rule'], approvalRef: 'approval:project', context,
      sha256: index.getConcept(['project', 'rule'])!.sha256, dependencies: [] }); index.refresh();
    expect(index.search('Shared old guideline').hits.map(hit => hit.document.key)).toEqual([['other', 'rule']]);
    expect(index.search('Shared old guideline', { mode: 'inspect' }).hits.find(hit => hit.document.key![0] === 'shared'))
      .toHaveProperty('exclusionReasons', ['overridden:project:rule']);
    documents[2] = { ...documents[2]!, source: documents[2]!.source.replace('type: Rule', 'type: Rule\nstatus: draft') };
    contents[0] = { ...contents[0]!, sha256: createHash('sha256').update(documents[2]!.source).digest('hex') }; index.refresh();
    expect(index.search('Shared old guideline').hits.map(hit => hit.document.key)).toEqual([['other', 'rule'], ['shared', 'rule']]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('confirmed L3 pitfall mounts keep same-name concepts isolated across packs', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-mount-namespace-'));
  const environment = createHash('sha256').update('tool profile A').digest('hex');
  const packs = ['format-pack', 'cleanup-pack'];
  const directories = packs.map(packId => {
    const directory = join(root, packId); mkdirSync(directory); writeFileSync(join(directory, 'code.txt'), 'applicable source');
    return { packId, directory };
  });
  const documents = packs.map((packId, i) => ({ packId, relPath: 'trap.md',
    source: `---\ntype: pitfall\nstatus: stable\nx_vane: {layer: L3, applies_to: [code.txt, tool]}\n---\nnamespaceprobe ${i === 0 ? 'Format source files before validation.' : 'Preserve scratch files for cleanup.'}` }));
  try {
    for (const count of [1, 2]) {
      const selected = documents.slice(0, count), contents: KnowledgeContentConfirmation[] = [], mounts: KnowledgeMountConfirmation[] = [];
      const index = openKnowledgeIndex({ cacheDirectory: join(root, `cache-${count}`), sources: { read: () => selected },
        anchorSources: directoryAnchorSource(directories), evidence: { context, read: () => ({ contents, mounts }), environment: () => environment } });
      try {
        for (const document of selected) {
          const key = [document.packId, 'trap'] as const;
          const dependencies: KnowledgeDependency[] = [
            { kind: 'source', packId: document.packId, path: 'code.txt', sha256: createHash('sha256').update('applicable source').digest('hex') },
            { kind: 'environment', name: 'tool', sha256: environment }];
          contents.push({ key, approvalRef: `approval:${document.packId}:content`, context, sha256: index.getConcept(key)!.sha256, dependencies });
          mounts.push({ approvalRef: `approval:${document.packId}:mount`, context, snapshot: index.previewMount(document.packId).snapshot, dependencies });
        }
        index.refresh();
        for (const document of selected) expect(index.getFreshness([document.packId, 'trap'])).toMatchObject({ state: 'fresh', mount: { state: 'confirmed' } });
        const scope = { paths: ['code.txt'], tools: ['tool'] }, keys = selected.map(document => [document.packId, 'trap']).sort();
        expect(index.search('namespaceprobe', { scope }).hits.map(hit => hit.document.key).sort()).toEqual(keys);
        const inspect = index.search('namespaceprobe', { scope, mode: 'inspect' }).hits;
        expect(inspect.map(hit => hit.document.key).sort()).toEqual(keys);
        expect(inspect.every(hit => !hit.exclusionReasons.includes('pitfall:ambiguous_alternatives'))).toBe(true);
      } finally { index.close(); }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('L3 changes are previewed and require a current external snapshot confirmation', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-mount-baseline-'));
  let source = '---\ntype: Rule\nx_vane: {layer: L3}\n---\nShared rule.';
  const mounts: KnowledgeMountConfirmation[] = [];
  const options = { cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'shared', relPath: 'rule.md', source }] },
    evidence: { context, read: () => ({ contents: [], mounts }) } };
  let index = openKnowledgeIndex(options);
  try {
    const first = index.previewMount('shared');
    expect(first).toMatchObject({ requiresConfirmation: true, added: ['rule.md'], changed: [], removed: [] });
    expect(index.search('Shared rule').hits).toEqual([]);
    mounts.push({ approvalRef: 'approval:shared-v1', context, dependencies: [], snapshot: first.snapshot });
    index.refresh();
    expect(index.getFreshness(['shared', 'rule'])).toMatchObject({ state: 'fresh', mount: { state: 'confirmed' } });
    expect(index.search('Shared rule').hits.map(hit => hit.document.key)).toEqual([['shared', 'rule']]);
    source = source.replace('Shared rule.', 'Shared rule updated.');
    const changed = index.previewMount('shared');
    expect(changed).toMatchObject({ requiresConfirmation: true, added: [], changed: ['rule.md'], removed: [] });
    index.refresh();
    expect(index.getFreshness(['shared', 'rule'])?.state).toBe('stale');
    expect(index.search('Shared rule').hits).toEqual([]);
    mounts[0] = { ...mounts[0]!, approvalRef: 'approval:shared-v2', snapshot: changed.snapshot };
    index.refresh();
    expect(index.search('Shared rule').hits).toHaveLength(1);
    index.close(); index = openKnowledgeIndex(options);
    expect(index.previewMount('shared').requiresConfirmation).toBe(false);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a content receipt cannot bypass changed dependencies of its L3 mount', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-mount-dependencies-'));
  const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot);
  writeFileSync(join(sourceRoot, 'code.txt'), 'original source');
  const contents: KnowledgeContentConfirmation[] = [];
  const mounts: KnowledgeMountConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'shared', relPath: 'rule.md', source: '---\ntype: Rule\nx_vane: {layer: L3}\n---\nMounted rule.' }] },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: sourceRoot }]),
    evidence: { context, read: () => ({ contents, mounts }) } });
  try {
    mounts.push({ context, approvalRef: 'approval:mount', snapshot: index.previewMount('shared').snapshot,
      dependencies: [{ kind: 'source', packId: 'project', path: 'code.txt',
        sha256: createHash('sha256').update('original source').digest('hex') }] });
    contents.push({ context, approvalRef: 'approval:content', key: ['shared', 'rule'],
      sha256: index.getConcept(['shared', 'rule'])!.sha256, dependencies: [] });
    expect(index.search('Mounted rule').hits).toHaveLength(1);
    writeFileSync(join(sourceRoot, 'code.txt'), 'changed source');
    expect(index.search('Mounted rule').hits).toEqual([]);
    expect(index.previewMount('shared').requiresConfirmation).toBe(true);
    expect(index.getFreshness(['shared', 'rule'])?.notices).toContain('Declared dependency changed');
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('another workspace content receipt does not suppress a current confirmed L3 mount baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-mount-context-'));
  const source = '---\ntype: Rule\nx_vane: {layer: L3}\n---\nContext mounted rule.';
  const contents: KnowledgeContentConfirmation[] = [];
  const mounts: KnowledgeMountConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'shared', relPath: 'rule.md', source }] },
    evidence: { context, read: () => ({ contents, mounts }) } });
  try {
    const sha256 = index.getConcept(['shared', 'rule'])!.sha256;
    contents.push({ context: { ...context, workspaceId: 'other-workspace' }, approvalRef: 'approval:other',
      key: ['shared', 'rule'], sha256, dependencies: [] });
    mounts.push({ context, approvalRef: 'approval:current', dependencies: [], snapshot: index.previewMount('shared').snapshot });
    expect(index.search('Context mounted rule').hits).toHaveLength(1);
    contents.push({ context, approvalRef: 'approval:changed', key: ['shared', 'rule'], sha256: '0'.repeat(64), dependencies: [] });
    expect(index.search('Context mounted rule').hits).toEqual([]);
    contents[1] = { ...contents[1]!, sha256 };
    contents.push({ ...contents[1]!, approvalRef: 'approval:ambiguous' });
    expect(index.search('Context mounted rule').hits).toEqual([]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('unreadable foreign-workspace content and mount dependencies do not block current retrieval', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-foreign-dependency-'));
  const source = '---\ntype: Rule\nx_vane: {layer: L2}\n---\nCurrent workspace rule.';
  const sha256 = createHash('sha256').update(source).digest('hex');
  const foreignContext = { ...context, workspaceId: 'foreign-workspace' };
  const dependencies = [{ kind: 'source' as const, packId: 'foreign', path: 'unreadable.txt', sha256 },
    { kind: 'environment' as const, name: 'foreign-only', sha256 }];
  let foreignReads = 0;
  const options = { cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'p', relPath: 'rule.md', source }] },
    anchorSources: { read: () => { foreignReads++; throw new Error('EACCES: foreign source'); } },
    evidence: { context, environment: () => { foreignReads++; throw new Error('Unavailable foreign environment'); },
      read: () => ({ contents: [{ context, approvalRef: 'current', key: ['p', 'rule'] as const, sha256, dependencies: [] },
        { context: foreignContext, approvalRef: 'foreign-content', key: ['p', 'rule'] as const, sha256, dependencies }],
      mounts: [{ context: foreignContext, approvalRef: 'foreign-mount', dependencies,
        snapshot: { packId: 'foreign', sha256, files: [] } }] }) } };
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    index = openKnowledgeIndex(options);
    expect(index.search('Current workspace rule').hits).toHaveLength(1);
    index.refresh();
    index.close(); index = openKnowledgeIndex(options);
    expect(index.search('Current workspace rule').hits).toHaveLength(1);
    expect(foreignReads).toBe(0);
  } finally { index?.close(); rmSync(root, { recursive: true, force: true }); }
});

test('declared Markdown provenance requires a matching confirmed dependency and live source recheck', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-declared-provenance-'));
  const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot);
  writeFileSync(join(sourceRoot, 'source.txt'), 'original');
  let source = '---\ntype: Rule\nsources: [{resource: source.txt}]\nx_vane: {layer: L2}\n---\nProvenance rule.';
  const contents: KnowledgeContentConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'p', relPath: 'rule.md', source }] },
    anchorSources: directoryAnchorSource([{ packId: 'p', directory: sourceRoot }]),
    evidence: { context, read: () => ({ contents }) } });
  try {
    contents.push({ context, approvalRef: 'fixture', key: ['p', 'rule'], sha256: index.getConcept(['p', 'rule'])!.sha256, dependencies: [] });
    expect(index.search('Provenance rule').hits).toEqual([]);
    contents[0] = { ...contents[0]!, dependencies: [{ kind: 'source', packId: 'p', path: 'source.txt',
      sha256: createHash('sha256').update('original').digest('hex') }] };
    expect(index.search('Provenance rule').hits).toHaveLength(1);
    writeFileSync(join(sourceRoot, 'source.txt'), 'changed');
    expect(index.search('Provenance rule').hits).toEqual([]);
    source = source.replace('source.txt', 'https://example.invalid/source');
    contents[0] = { ...contents[0]!, sha256: createHash('sha256').update(source).digest('hex') };
    expect(index.search('Provenance rule').hits).toEqual([]);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
