import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { discoverProject } from '../src/index.js';

test('project facts preserve explicit scripts and package manager declarations without executing scripts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-project-facts-'));
  const command = 'node -e "require(\'node:fs\').writeFileSync(\'executed\', \'unexpected\')"';
  const source = JSON.stringify({ scripts: { test: command }, packageManager: 'pnpm@12.30.1' });
  writeFileSync(join(root, 'package.json'), source);
  try {
    const card = await discoverProject(root);
    expect(card).toHaveProperty('facts', expect.arrayContaining([
      expect.objectContaining({ id: 'package.json#scripts.test', kind: 'script', value: command, level: 'declared' }),
      expect.objectContaining({ id: 'package.json#packageManager', kind: 'package-manager', value: 'pnpm@12.30.1', level: 'declared' }),
    ]));
    expect(existsSync(join(root, 'executed'))).toBe(false);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(source);
    expect(card.git.isRepository).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('declared facts bind known configuration and lockfile bytes without guessing test filters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-project-dependencies-'));
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"vitest"}}');
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  try {
    const before = await discoverProject(root);
    expect(before.facts).toContainEqual(expect.objectContaining({ id: 'config:tsconfig.json', kind: 'config', value: 'tsconfig.json', level: 'declared' }));
    const testFact = before.facts.find(fact => fact.id === 'package.json#scripts.test');
    expect(testFact?.dependencies.map(source => source.path)).toEqual(['package.json', 'pnpm-lock.yaml', 'tsconfig.json']);
    expect(testFact?.value).toBe('vitest');
    expect(before.facts.some(fact => fact.kind === 'package-manager')).toBe(false);
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');
    const after = await discoverProject(root);
    expect(after.facts.find(fact => fact.id === testFact?.id)?.dependencyDigest).not.toBe(testFact?.dependencyDigest);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
