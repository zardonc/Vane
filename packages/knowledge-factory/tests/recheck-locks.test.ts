import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryAnchorSource, directoryKnowledgeSource, directoryKnowledgeWriter, directoryProjectFacts,
  type KnowledgeContentConfirmation } from '../src/index.js';
import { openLegacyIndexFixture as openKnowledgeIndex } from './fixtures/legacy-index.js';

test('external rechecks do not hold the index writer lock during refresh, search or batch transitions', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-recheck-locks-'));
  const project = join(root, 'project'), pack = join(project, 'knowledge'); mkdirSync(project); mkdirSync(pack);
  writeFileSync(join(project, 'package.json'), '{"scripts":{"test":"vitest"}}');
  writeFileSync(join(project, 'code.txt'), 'source');
  const source = '---\ntype: Rule\nx_vane:\n  layer: L2\n  anchors: [{path: code.txt, lines: [1, 1], sha256: '
    + createHash('sha256').update('source').digest('hex') + '}]\n---\nLock recheck rule.';
  writeFileSync(join(pack, 'rule.md'), source);
  const sources = directoryKnowledgeSource([{ packId: 'p', directory: pack }]);
  const anchors = directoryAnchorSource([{ packId: 'p', directory: project }]);
  const facts = directoryProjectFacts('p', project);
  const context = { workspaceId: 'w', sourceVersion: 'v', environmentDigest: 'e' };
  const contents: KnowledgeContentConfirmation[] = [];
  const observed = new Set<string>(); let probe = false;
  const check = (kind: string) => {
    if (!probe || observed.has(kind)) return;
    observed.add(kind);
    // A second public index must be able to acquire its own brief metadata write.
    const sibling = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'), sources }); sibling.close();
  };
  const index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'), sources,
    anchorSources: { ...anchors, read: (packId, path) => { check('source'); return anchors.read(packId, path); } },
    projectFacts: { ...facts, read: () => { check('facts'); return facts.read(); } },
    writer: directoryKnowledgeWriter([{ packId: 'p', directory: pack }]),
    evidence: { context, read: () => { check('approval'); return { contents }; },
      environment: () => { check('environment'); return 'a'.repeat(64); } } });
  try {
    contents.push({ context, key: ['p', 'rule'], approvalRef: 'fixture', sha256: index.getConcept(['p', 'rule'])!.sha256,
      dependencies: [{ kind: 'environment', name: 'tool', sha256: 'a'.repeat(64) }] });
    probe = true;
    writeFileSync(join(pack, 'rule.md'), source + '\nchanged');
    expect(() => index.refresh()).not.toThrow();
    expect(observed).toEqual(new Set(['source', 'facts', 'approval', 'environment']));
    observed.clear(); expect(() => index.search('Lock recheck', { mode: 'inspect' })).not.toThrow();
    observed.clear(); const batch = index.beginWriteBatch({ packId: 'p', paths: ['rule.md'] });
    expect(index.getFreshness(['p', 'rule'])?.state).toBe('updating');
    observed.clear(); expect(index.abortWriteBatch(batch).status).toBe('aborted');
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
