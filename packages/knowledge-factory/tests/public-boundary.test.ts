import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openKnowledgeIndex } from '../src/index.js';

test('production knowledge index exposes no legacy batch mutation authority', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-public-index-'));
  const index = openKnowledgeIndex({ cacheDirectory: root, sources: { read: () => [] } });
  try {
    for (const name of ['beginWriteBatch', 'commitWriteBatch', 'rollbackWriteBatch']) {
      expect(name in index, name).toBe(false);
    }
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
