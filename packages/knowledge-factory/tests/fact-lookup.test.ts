import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryProjectFacts, openKnowledgeIndex } from '../src/index.js';

test('lookup_facts exposes declared evidence, invalidates changed dependencies and rebuilds without executing scripts', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-declared-facts-'));
  const project = join(root, 'project'); mkdirSync(project);
  const manifest = join(project, 'package.json');
  const original = '{"scripts":{"test":"touch NEVER_EXECUTED"},"packageManager":"pnpm@12.30.1"}';
  writeFileSync(manifest, original);
  writeFileSync(join(project, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
  writeFileSync(join(project, 'tsconfig.json'), '{}');
  const options = { cacheDirectory: join(root, 'cache'), sources: { read: () => [] },
    projectFacts: directoryProjectFacts('project-A', project) };
  let index = openKnowledgeIndex(options);
  try {
    const facts = index.lookup_facts();
    expect(facts.facts.map(fact => fact.id)).toEqual(['config:tsconfig.json', 'package.json#packageManager', 'package.json#scripts.test']);
    expect(facts.facts.find(fact => fact.kind === 'script')).toMatchObject({ projectId: 'project-A', level: 'declared',
      value: 'touch NEVER_EXECUTED', state: 'fresh', sources: [{ path: 'package.json', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
      dependencies: [{ path: 'package.json' }, { path: 'pnpm-lock.yaml' }, { path: 'tsconfig.json' }], exclusionReasons: [] });
    expect(index.lookup_facts('invented-single-file-test-command').facts).toEqual([]);
    const before = statSync(manifest);
    writeFileSync(manifest, original.replace('touch', 'echo ')); utimesSync(manifest, before.atime, before.mtime);
    expect(statSync(manifest).size).toBe(Buffer.byteLength(original));
    expect(index.lookup_facts().facts).toEqual([]);
    expect(index.lookup_facts('scripts.test', { mode: 'inspect' }).facts[0]).toMatchObject({ state: 'stale', level: 'declared',
      value: 'touch NEVER_EXECUTED', exclusionReasons: expect.arrayContaining(['dependency:changed:package.json']) });
    index.refresh();
    expect(index.lookup_facts('scripts.test').facts[0]?.value).toBe('echo  NEVER_EXECUTED');
    writeFileSync(join(project, 'pnpm-lock.yaml'), 'lockfileVersion: 8');
    expect(index.lookup_facts().facts).toEqual([]);
    index.refresh();
    writeFileSync(join(project, 'vite.config.ts'), 'export default {}');
    expect(index.lookup_facts().facts).toEqual([]);
    index.refresh();
    expect(index.lookup_facts().facts).toHaveLength(4);
    expect(existsSync(join(project, 'NEVER_EXECUTED'))).toBe(false);
    const latestManifest = readFileSync(manifest);
    const latest = index.lookup_facts().facts;
    index.close(); rmSync(options.cacheDirectory, { recursive: true, force: true });
    index = openKnowledgeIndex(options);
    expect(index.lookup_facts().facts).toEqual(latest);
    expect(readFileSync(manifest)).toEqual(latestManifest);
  } finally { index.close(); rmSync(root, { recursive: true, force: true }); }
});
