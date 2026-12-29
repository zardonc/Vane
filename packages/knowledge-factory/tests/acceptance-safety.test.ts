import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryAnchorSource, directoryKnowledgeWriter, type KnowledgeContentConfirmation, type KnowledgeMountConfirmation } from '../src/index.js';
import { openLegacyIndexFixture as openKnowledgeIndex } from './fixtures/legacy-index.js';

const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
const context = { workspaceId: 'A', sourceVersion: 'revision-A', environmentDigest: 'profile-A' };

test('C1 pitfalls require a matching path, tool or error query and superseded cards leave default retrieval', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-c1-scope-'));
  const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot); writeFileSync(join(sourceRoot, 'code.txt'), 'hello');
  let source = '---\ntype: pitfall\nx_vane: {layer: L2, applies_to: ["packages/db/**", dbtool, SQLITE_CONSTRAINT]}\n---\nDatabase constraint workaround.';
  const contents: KnowledgeContentConfirmation[] = [];
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { read: () => [{ packId: 'project', relPath: 'trap.md', source }] },
    anchorSources: directoryAnchorSource([{ packId: 'project', directory: sourceRoot }]),
    evidence: { context, read: () => ({ contents }), environment: () => HELLO } });
  try {
    contents.push({ context, key: ['project', 'trap'], approvalRef: 'approved:trap',
      sha256: index.getConcept(['project', 'trap'])!.sha256,
      dependencies: [{ kind: 'source', packId: 'project', path: 'code.txt', sha256: HELLO },
        { kind: 'environment', name: 'toolchain', sha256: HELLO }] });
    expect(index.search('constraint').hits).toEqual([]);
    expect(index.search('constraint', { mode: 'inspect' }).hits[0]?.exclusionReasons).toContain('scope:pitfall-unmatched');
    expect(index.search('constraint', { scope: { paths: ['packages/db/connection.ts'] } }).hits).toHaveLength(1);
    expect(index.search('constraint', { scope: { paths: ['packages/web/db.ts'] } }).hits).toEqual([]);
    expect(index.search('constraint', { scope: { tools: ['dbtool'] } }).hits).toHaveLength(1);
    expect(index.search('SQLITE_CONSTRAINT').hits).toHaveLength(1);
    expect(index.getConcept(['project', 'trap'])?.trust.tier).toBe('unverified');
    source = source.replace('type: pitfall', 'type: pitfall\nsuperseded_by: replacement.md');
    contents[0] = { ...contents[0]!, sha256: createHash('sha256').update(source).digest('hex') };
    expect(index.search('constraint', { scope: { tools: ['dbtool'] } }).hits).toEqual([]);
    expect(index.search('constraint', { mode: 'inspect', scope: { tools: ['dbtool'] } }).hits[0]?.exclusionReasons)
      .toContain('superseded-by:replacement.md');
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});

test('S02 L2 and L3 recheck each workspace, expiry, invalid dates, updating and same-timestamp source replacement', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-s02-workspaces-'));
  const sourceA = join(root, 'A'), sourceB = join(root, 'B'); mkdirSync(sourceA); mkdirSync(sourceB);
  writeFileSync(join(sourceA, 'code.txt'), 'hello'); writeFileSync(join(sourceB, 'code.txt'), 'other');
  const makeSource = (layer: string, staleAfter: string) => `---\ntype: Rule\nstale_after: ${staleAfter}\nx_vane:\n  layer: ${layer}\n  anchors: [{path: code.txt, lines: [1, 1], sha256: ${HELLO}}]\n---\nWorkspace evidence.`;
  const documents = [{ packId: 'project', relPath: 'project.md', source: makeSource('L2', '2099-01-01') },
    { packId: 'shared', relPath: 'shared.md', source: makeSource('L3', '2099-01-01') }];
  for (const document of documents) writeFileSync(join(sourceA, document.relPath), document.source);
  const mountsA: KnowledgeMountConfirmation[] = [], mountsB: KnowledgeMountConfirmation[] = [];
  const contextB = { ...context, workspaceId: 'B', sourceVersion: 'revision-B' };
  const optionsA = { cacheDirectory: join(root, 'cache-A'), sources: { read: () => documents },
    anchorSources: directoryAnchorSource(['project', 'shared'].map(packId => ({ packId, directory: sourceA }))),
    writer: directoryKnowledgeWriter(['project', 'shared'].map(packId => ({ packId, directory: sourceA }))),
    evidence: { context, read: () => ({ contents: [], mounts: mountsA }) } };
  let indexA = openKnowledgeIndex(optionsA);
  const indexB = openKnowledgeIndex({ cacheDirectory: join(root, 'cache-B'), sources: { read: () => documents },
    anchorSources: directoryAnchorSource(['project', 'shared'].map(packId => ({ packId, directory: sourceB }))),
    evidence: { context: contextB, read: () => ({ contents: [], mounts: mountsB }) } });
  const confirm = () => {
    mountsA[0] = { approvalRef: 'fixture:A', context, dependencies: [], snapshot: indexA.previewMount('shared').snapshot };
    mountsB[0] = { approvalRef: 'fixture:B', context: contextB, dependencies: [], snapshot: indexB.previewMount('shared').snapshot };
  };
  try {
    confirm();
    expect(indexA.search('Workspace evidence').hits).toHaveLength(2);
    expect(indexB.search('Workspace evidence').hits).toEqual([]);
    for (const document of documents) document.source = document.source.replace('2099-01-01', '2000-01-01');
    confirm();
    expect(indexA.search('Workspace evidence').hits).toEqual([]);
    expect(indexA.search('Workspace evidence', { mode: 'inspect' }).hits.every(hit => hit.freshness.state === 'stale')).toBe(true);
    for (const document of documents) document.source = document.source.replace('2000-01-01', 'invalid-date');
    confirm();
    expect(indexA.search('Workspace evidence', { mode: 'inspect' }).hits.every(hit => hit.freshness.state === 'unknown')).toBe(true);
    for (const document of documents) document.source = document.source.replace('invalid-date', '2099-01-01');
    confirm(); indexA.refresh();
    const batches = documents.map(document => indexA.beginWriteBatch({ packId: document.packId, paths: [document.relPath] }));
    expect(indexA.search('Workspace evidence').hits).toEqual([]);
    expect(indexA.search('Workspace evidence', { mode: 'inspect' }).hits.every(hit => hit.freshness.state === 'updating')).toBe(true);
    for (const batch of batches) indexA.abortWriteBatch(batch);
    expect(indexA.search('Workspace evidence').hits).toHaveLength(2);
    const before = statSync(join(sourceA, 'code.txt'));
    writeFileSync(join(sourceA, 'code.txt'), 'HELLO'); utimesSync(join(sourceA, 'code.txt'), before.atime, before.mtime);
    expect(indexA.search('Workspace evidence').hits).toEqual([]);
    indexA.close(); indexA = openKnowledgeIndex(optionsA);
    expect(indexA.search('Workspace evidence').hits).toEqual([]);
    expect(indexB.search('Workspace evidence').hits).toEqual([]);
    writeFileSync(join(sourceA, 'code.txt'), 'hello');
    expect(indexA.search('Workspace evidence').hits).toHaveLength(2);
  } finally { indexA.close(); indexB.close(); rmSync(root, { recursive: true, force: true }); }
});
