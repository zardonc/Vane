import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService } from '../src/workspace/service.js';
import { git, text } from '../src/workspace/delivery-git.js';
import { protectedGitDigest, protectedGitDigests } from '../src/workspace/dispatch.js';

async function fixture() {
  const parent = resolve('target/phase1a-git-batch-fixtures'); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'case-')), source = join(root, 'source'); await mkdir(source);
  await git(source, ['init', '-b', 'main']);
  await writeFile(join(source, '.gitignore'), 'ignored*\n');
  await writeFile(join(source, 'code'), 'baseline\n');
  await writeFile(join(source, 'ignored-tracked'), 'tracked baseline\n');
  await git(source, ['add', '.gitignore', 'code']); await git(source, ['add', '--force', 'ignored-tracked']);
  await git(source, ['commit', '-m', 'baseline']);
  const sha = await text(source, ['rev-parse', 'HEAD']), store = new RuntimeStore(join(root, 'runtime.db'));
  store.putProject({ id: 'p', name: 'fixture', cwd: source }); store.putTask({ id: 't', projectId: 'p', kind: 'general', cwd: source });
  const service = new WorkspaceService(store, { locks: { async acquire() { return { async release() {}, onLost() {} }; } } });
  const workspace = await service.prepare({ taskId: 't', workspaceId: 'w', operationId: 'op', sourceCwd: source,
    selectedCommit: sha, controlRoot: join(root, '.vane-wt') });
  const confirmation = { workspaceId: workspace.id, cwd: workspace.cwd, baselineSha: sha, writeBoundary: workspace.cwd };
  return { source, sha, store, service, workspace, confirmation, async close() { await service.close(); store.close(); } };
}

test.each(['baselines/op', 'runs/w'])('own exact pin %s rejects same-SHA symbolic substitution and accepts restored direct identity', async name => {
  const f = await fixture(), ref = `refs/vane/${name}`;
  try {
    expect((await f.service.validateExecution(f.confirmation)).id).toBe(f.workspace.id);
    const raw = await readFile(join(f.workspace.commonDir, ref));
    await git(f.source, ['symbolic-ref', ref, 'refs/heads/main']);
    await expect(f.service.validateExecution(f.confirmation)).rejects.toThrow('WORKSPACE_PIN_CHANGED');
    await writeFile(join(f.workspace.commonDir, ref), raw);
    expect((await f.service.validateExecution(f.confirmation)).baselineSha).toBe(f.sha);
    await git(f.source, ['update-ref', '--no-deref', '-d', ref]);
    await expect(f.service.validateExecution(f.confirmation)).rejects.toThrow('WORKSPACE_PIN_CHANGED');
  } finally { await f.close(); }
});

test('protected source enumeration retains ignored tracked files and ordinary untracked files while excluding ignored untracked bytes', async () => {
  const f = await fixture(), digest = () => protectedGitDigest(f.workspace);
  try {
    const before = await digest();
    await writeFile(join(f.source, 'ignored-untracked'), 'cache\n'); expect(await digest()).toBe(before);
    await writeFile(join(f.source, 'ignored-tracked'), 'changed tracked bytes\n'); expect(await digest()).not.toBe(before);
    await writeFile(join(f.source, 'ignored-tracked'), 'tracked baseline\n'); expect(await digest()).toBe(before);
    await writeFile(join(f.source, 'untracked space.txt'), 'unknown bytes\n'); const unknown = await digest(); expect(unknown).not.toBe(before);
    await writeFile(join(f.source, 'untracked space.txt'), 'changed unknown bytes\n'); expect(await digest()).not.toBe(unknown);
  } finally { await f.close(); }
});

test('protectedGitDigests matches separate full and metadata digest calls byte-for-byte', async () => {
  const f = await fixture();
  try {
    const combined = await protectedGitDigests(f.workspace, [], f.store);
    const full = await protectedGitDigest(f.workspace, [], false, f.store);
    const metadata = await protectedGitDigest(f.workspace, [], true, f.store);
    expect(combined.fullDigest).toBe(full);
    expect(combined.metadataDigest).toBe(metadata);
    expect(combined.fullDigest).not.toBe(combined.metadataDigest);
  } finally { await f.close(); }
});

test.each([
  ['attached branch', ['checkout', '-b', 'user-branch']],
  ['unborn attached branch', ['symbolic-ref', 'HEAD', 'refs/heads/unborn']],
])('validateExecution rejects %s', async (_label, args) => {
  const f = await fixture();
  try {
    await git(f.workspace.cwd, args);
    await expect(f.service.validateExecution(f.confirmation)).rejects.toThrow('WORKSPACE_USER_BRANCH_ATTACHED');
  } finally { await f.close(); }
});
