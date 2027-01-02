import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { discoverProject } from '../src/index.js';

test('ProjectPreflightCard discovers an existing clean Git project without changing any files or Git status', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vane-discovery-'));
  try {
    await mkdir(join(root, 'docs'));
    for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'okf-pack.yaml']) {
      await writeFile(join(root, name), `existing ${name}\n`);
    }
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '--quiet');
    // Keep fixture commits from launching background Git maintenance during snapshots.
    git('config', 'gc.auto', '0');
    git('config', 'maintenance.auto', 'false');
    git('add', '.');
    git('-c', 'user.name=Vane Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'fixture');
    const snapshot = async () => {
      const paths = (await readdir(root, { recursive: true })).sort();
      const files = await Promise.all(paths.map(async path => {
        try { return [path, (await readFile(join(root, path))).toString('hex')]; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EISDIR') return [path, 'directory']; throw error; }
      }));
      return files;
    };
    const before = await snapshot();
    const card = await discoverProject(root);
    expect(card).toMatchObject({
      mode: 'sidecar-read-only',
      readmePaths: ['README.md'], docsPaths: ['docs'],
      agentInstructionPaths: ['AGENTS.md', 'CLAUDE.md'], packManifestPaths: ['okf-pack.yaml'],
      git: { isRepository: true, status: '' }, warnings: [],
    });
    expect(await snapshot()).toEqual(before);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Git inspection failure is reported as unknown and discovery never mistakes symlinks for project files', async () => {
  const card = await discoverProject('/fixture', {
    list: async () => [
      { name: 'README', kind: 'file' }, { name: 'docs', kind: 'other' },
      { name: 'AGENTS.md', kind: 'other' }, { name: 'CLAUDE.md', kind: 'file' },
    ],
    git: async () => { throw new Error('Git unavailable'); },
  });
  expect(card).toMatchObject({ readmePaths: ['README'], docsPaths: [], agentInstructionPaths: ['CLAUDE.md'],
    git: { isRepository: null }, warnings: ['Git inspection unavailable; repository status is unknown'] });
  expect(Object.isFrozen(card.agentInstructionPaths)).toBe(true);
});

test('discovery prevents a repository fsmonitor hook from writing during Git status inspection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vane-fsmonitor-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '--quiet');
    // Keep fixture commits from launching background Git maintenance during snapshots.
    git('config', 'gc.auto', '0');
    git('config', 'maintenance.auto', 'false');
    await writeFile(join(root, 'README.md'), 'fixture\n');
    git('add', '.');
    git('-c', 'user.name=Vane Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'fixture');
    const hook = join(root, '.git', 'fsmonitor-test');
    await writeFile(hook, '#!/bin/sh\nprintf invoked > .git/fsmonitor-was-run\nexit 1\n', { mode: 0o755 });
    git('config', 'core.fsmonitor', hook.replaceAll('\\', '/'));
    const card = await discoverProject(root);
    expect(card.git).toMatchObject({ isRepository: true, status: '' });
    expect(await readdir(join(root, '.git'))).not.toContain('fsmonitor-was-run');
  } finally { await rm(root, { recursive: true, force: true }); }
});
