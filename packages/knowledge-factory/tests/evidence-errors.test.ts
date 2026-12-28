import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openKnowledgeIndex, type KnowledgeContentConfirmation } from '../src/index.js';

test('malformed or ambiguous external approval evidence stays unknown and survives cache rebuild outside the index', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-evidence-errors-'));
  const cache = join(root, 'cache'), approved = join(root, 'approved.json');
  const context = { workspaceId: 'A', sourceVersion: 'version-A', environmentDigest: 'environment-A' };
  writeFileSync(approved, '[]');
  const options = { cacheDirectory: cache,
    sources: { read: () => [{ packId: 'project', relPath: 'rule.md', source: '---\ntype: Rule\nx_vane: {layer: L2}\n---\nEvidence safety.' }] },
    evidence: { context, read: () => ({ contents: JSON.parse(readFileSync(approved, 'utf8')) as KnowledgeContentConfirmation[] }) } };
  let index = openKnowledgeIndex(options);
  try {
    const baseline = { context, key: ['project', 'rule'], approvalRef: 'approved:rule',
      sha256: index.getConcept(['project', 'rule'])!.sha256, dependencies: [] };
    writeFileSync(approved, JSON.stringify([{ ...baseline, dependencies: [null] }]));
    expect(index.search('Evidence safety').hits).toEqual([]);
    expect(index.getFreshness(['project', 'rule'])?.state).toBe('unknown');
    writeFileSync(approved, JSON.stringify([baseline, baseline]));
    expect(index.search('Evidence safety').hits).toEqual([]);
    expect(index.getFreshness(['project', 'rule'])?.notices.some(notice => /ambiguous/i.test(notice))).toBe(true);
    writeFileSync(approved, JSON.stringify([{ ...baseline, dependencies: [{ kind: 'unrecognized', sha256: baseline.sha256 }] }]));
    expect(index.search('Evidence safety').hits).toEqual([]);
    writeFileSync(approved, JSON.stringify([baseline]));
    expect(index.search('Evidence safety').hits).toHaveLength(1);
    const approvalBytes = readFileSync(approved);
    index.close(); rmSync(cache, { recursive: true, force: true });
    index = openKnowledgeIndex(options);
    expect(index.search('Evidence safety').hits).toHaveLength(1);
    expect(readFileSync(approved)).toEqual(approvalBytes);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
