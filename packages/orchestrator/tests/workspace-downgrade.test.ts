import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore, WorkspaceService } from '../src/index.js';

test.each(['non-git', 'unborn', 'gitlink', 'symlink', 'conflict'] as const)(
  'W12 unsupported %s source preserves its files and index without admitting a workspace', async kind => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'vane-w28-downgrade-'))), source = join(root, 'source');
    mkdirSync(source);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=0', '-C', source, ...args],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'core.symlinks', 'false');
    git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'fixture');
    writeFileSync(join(source, 'hello.txt'), 'baseline\n'); git('add', '.'); git('commit', '-m', 'baseline');
    let selectedCommit = git('rev-parse', 'HEAD');
    if (kind === 'non-git' || kind === 'unborn') {
      renameSync(join(source, '.git'), join(root, 'retained-git'));
      if (kind === 'unborn') git('init', '-b', 'main');
    } else if (kind === 'gitlink') {
      git('update-index', '--add', '--cacheinfo', `160000,${selectedCommit},nested`);
      git('commit', '-m', 'gitlink'); selectedCommit = git('rev-parse', 'HEAD');
    } else if (kind === 'symlink') {
      // core.symlinks=false materializes a Git symlink as a regular file on Windows.
      writeFileSync(join(source, 'link.txt'), 'hello.txt'); git('add', 'link.txt');
      const blob = git('hash-object', 'link.txt');
      git('update-index', '--cacheinfo', `120000,${blob},link.txt`);
      git('commit', '-m', 'symlink'); selectedCommit = git('rev-parse', 'HEAD');
    } else {
      git('checkout', '-b', 'other'); writeFileSync(join(source, 'hello.txt'), 'other\n'); git('commit', '-am', 'other');
      git('checkout', 'main'); writeFileSync(join(source, 'hello.txt'), 'main\n'); git('commit', '-am', 'main');
      selectedCommit = git('rev-parse', 'HEAD');
      expect(() => git('merge', 'other')).toThrow();
    }
    const indexPath = join(kind === 'non-git' ? join(root, 'retained-git') : join(source, '.git'), 'index');
    const index = kind === 'unborn' ? undefined : readFileSync(indexPath);
    const file = readFileSync(join(source, 'hello.txt'));
    const store = new RuntimeStore(join(root, 'runtime.db'));
    store.putProject({ id: 'p', name: 'project', cwd: source });
    store.putTask({ id: 't', projectId: 'p', kind: 'general', cwd: source });
    const service = new WorkspaceService(store, { locks: { async acquire() { throw new Error('unexpected_lock_before_downgrade'); } } });
    try {
      const category = kind === 'non-git' ? 'NON_GIT' : kind === 'unborn' ? 'UNBORN' : kind === 'conflict' ? 'DIRTY' : 'LINK_OR_SUBMODULE';
      await expect(service.prepare({ taskId: 't', workspaceId: 'w', operationId: 'op', sourceCwd: source,
        selectedCommit, controlRoot: join(root, '.vane-wt') })).rejects.toThrow(`WORKSPACE_DOWNGRADE_${category}`);
      expect(service.list()).toEqual([]); expect(readFileSync(join(source, 'hello.txt'))).toEqual(file);
      if (index) expect(readFileSync(indexPath)).toEqual(index);
    } finally { await service.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
  });
