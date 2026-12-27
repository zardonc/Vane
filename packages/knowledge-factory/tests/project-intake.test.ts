import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { directoryKnowledgeSource, discoverProject, openKnowledgeIndex } from '../src/index.js';

async function snapshot(root: string) {
  const paths = (await readdir(root, { recursive: true })).sort();
  const result: Record<string, string> = {};
  for (const path of paths) {
    const file = join(root, path);
    if ((await stat(file)).isFile()) result[path] = (await readFile(file)).toString('hex');
  }
  return result;
}

test('dirty project intake preserves staged, unstaged, untracked, and real Git index bytes', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'vane-dirty-intake-'));
  const root = join(fixture, 'project');
  await mkdir(root);
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', '-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    git('init', '--quiet');
    await writeFile(join(root, 'tracked.txt'), 'baseline\n');
    await writeFile(join(root, 'rule.md'), '---\ntype: Rule\n---\nOriginal rule.');
    git('add', '.');
    git('-c', 'user.name=Vane Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'fixture');
    await writeFile(join(root, 'tracked.txt'), 'staged\n'); git('add', 'tracked.txt');
    await writeFile(join(root, 'tracked.txt'), 'unstaged after staging\n');
    await writeFile(join(root, 'untracked.bin'), Buffer.from([0, 255, 17, 42]));
    const before = await snapshot(root);
    const originalIndex = await readFile(join(root, '.git', 'index'));
    const card = await discoverProject(root);
    index = openKnowledgeIndex({ cacheDirectory: join(fixture, 'cache'),
      sources: directoryKnowledgeSource([{ packId: 'project', directory: root }]) });
    expect(card.git.status).toContain('MM tracked.txt');
    expect(card.git.status).toContain('?? untracked.bin');
    expect(index.getConcept(['project', 'rule'])?.body).toBe('Original rule.');
    expect(await readFile(join(root, '.git', 'index'))).toEqual(originalIndex);
    expect(await snapshot(root)).toEqual(before);
  } finally { index?.close(); await rm(fixture, { recursive: true, force: true }); }
});

test('non-Git project intake keeps original files intact and uses an external cache', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'vane-plain-intake-'));
  const root = join(fixture, 'project');
  await mkdir(root);
  let index: ReturnType<typeof openKnowledgeIndex> | undefined;
  try {
    await writeFile(join(root, 'README.md'), 'Existing project\r\n');
    await writeFile(join(root, 'rule.md'), '---\ntype: Rule\n---\nOriginal rule.');
    const before = await snapshot(root);
    expect((await discoverProject(root)).git.isRepository).toBe(false);
    index = openKnowledgeIndex({ cacheDirectory: join(fixture, 'cache'),
      sources: directoryKnowledgeSource([{ packId: 'project', directory: root }]) });
    expect(index.getConcept(['project', 'rule'])?.body).toBe('Original rule.');
    expect(await snapshot(root)).toEqual(before);
  } finally { index?.close(); await rm(fixture, { recursive: true, force: true }); }
});
