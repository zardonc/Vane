import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryKnowledgeSource, directoryKnowledgeWriter } from '../src/index.js';
import { openLegacyIndexFixture as openKnowledgeIndex } from './fixtures/legacy-index.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'vane-intake-files-'));
  const pack = join(root, 'pack');
  const outside = join(root, 'outside');
  mkdirSync(pack); mkdirSync(outside);
  writeFileSync(join(outside, 'rule.md'), '---\ntype: Rule\n---\nOriginal rule.');
  return { root, pack, outside };
}

test('the filesystem importer explicitly rejects an unknown directory link without reading or rewriting it', () => {
  const f = fixture();
  try {
    symlinkSync(f.outside, join(f.pack, 'linked'), 'junction');
    const original = readFileSync(join(f.outside, 'rule.md'));
    const source = directoryKnowledgeSource([{ packId: 'project', directory: f.pack }]);
    expect(() => source.read()).toThrow(/link/i);
    expect(readFileSync(join(f.outside, 'rule.md'))).toEqual(original);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('hard-linked knowledge aliases are rejected instead of receiving independent identities', () => {
  const f = fixture();
  try {
    linkSync(join(f.outside, 'rule.md'), join(f.pack, 'alias.md'));
    const source = directoryKnowledgeSource([{ packId: 'project', directory: f.pack }]);
    expect(() => source.read()).toThrow(/hard.link|alias/i);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('one mounted pack identity cannot designate two physical directories', () => {
  const f = fixture();
  try {
    expect(() => directoryKnowledgeSource([{ packId: 'project', directory: f.pack },
      { packId: 'project', directory: f.outside }])).toThrow(/duplicate.*pack/i);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('an unknown directory link cannot be used as the mounted pack root', () => {
  const f = fixture();
  try {
    const alias = join(f.root, 'alias');
    symlinkSync(f.outside, alias, 'junction');
    expect(() => directoryKnowledgeSource([{ packId: 'project', directory: alias }])).toThrow(/link/i);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
test('explicit new knowledge writes use x_vane while imported legacy source stays unchanged', () => {
  const f = fixture();
  const legacy = '---\ntype: Rule\nx_console: {layer: L2}\n---\nLegacy rule.';
  writeFileSync(join(f.pack, 'legacy.md'), legacy);
  const index = openKnowledgeIndex({ cacheDirectory: join(f.root, 'cache'),
    sources: directoryKnowledgeSource([{ packId: 'project', directory: f.pack }]),
    writer: directoryKnowledgeWriter([{ packId: 'project', directory: f.pack }]) });
  try {
    const batch = index.beginWriteBatch({ packId: 'project', paths: ['new.md'] });
    expect(() => index.commitWriteBatch(batch, [{ path: 'new.md', content: legacy, base_sha256: null }])).toThrow(/x_vane/i);
    expect(existsSync(join(f.pack, 'new.md'))).toBe(false);
    const content = legacy.replace('x_console:', 'x_vane:');
    expect(index.commitWriteBatch(batch, [{ path: 'new.md', content, base_sha256: null }])).toMatchObject({ status: 'committed' });
    expect(readFileSync(join(f.pack, 'new.md'), 'utf8')).toBe(content);
    expect(readFileSync(join(f.pack, 'legacy.md'), 'utf8')).toBe(legacy);
  } finally { index.close(); rmSync(f.root, { recursive: true, force: true }); }
});
