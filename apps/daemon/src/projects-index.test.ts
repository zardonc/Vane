import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore } from '@vane/orchestrator';
import { Projects } from './projects.js';

test('a failed index rebuild can recover after the Git baseline returns to its previous value', async () => {
  const evidence = resolve('target/projects-index-tests');
  mkdirSync(evidence, { recursive: true });
  const fixture = mkdtempSync(join(evidence, 'rebuild-'));
  const workspace = join(fixture, 'workspace'), pack = join(fixture, 'pack'), data = join(fixture, 'data');
  const unavailable = join(fixture, 'pack-unavailable'), hooks = join(fixture, 'empty-hooks');
  for (const path of [workspace, pack, data, hooks]) mkdirSync(path);
  const git = (...args: string[]) => execFileSync('git', ['-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Vane fixture', '-c', 'user.email=vane-fixture@example.invalid', ...args],
  { cwd: workspace, windowsHide: true, timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  writeFileSync(join(pack, 'rule.md'), '---\ntype: Rule\nx_vane: { layer: L2 }\n---\ncache sentinel\n');
  writeFileSync(join(workspace, 'source.txt'), 'baseline A\n');
  git('init', '-q'); git('add', 'source.txt'); git('commit', '-qm', 'fixture A');
  const baseline = git('rev-parse', 'HEAD');
  const store = new RuntimeStore(join(data, 'runtime.sqlite')), projects = new Projects(store, data);
  let moved = false;
  try {
    const { project } = await projects.open(workspace, [{ packId: 'project', directory: pack }]);
    expect(() => projects.index(project.id).search('cache sentinel')).not.toThrow();
    writeFileSync(join(workspace, 'source.txt'), 'baseline B\n');
    git('add', 'source.txt'); git('commit', '-qm', 'fixture B');
    renameSync(pack, unavailable); moved = true;
    expect(() => projects.index(project.id)).toThrow();
    renameSync(unavailable, pack); moved = false;
    git('update-ref', 'HEAD', baseline);
    expect(() => projects.index(project.id).search('cache sentinel')).not.toThrow();
    expect(() => projects.index(project.id).search('second query')).not.toThrow();
  } finally {
    if (moved) renameSync(unavailable, pack);
    projects.close(); store.close();
  }
});
