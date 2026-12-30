import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverProject, parseOkfBundle, parseOkfDocument } from '../index.js';

/** Self-contained verification fixture. Never accepts a user's project path. */
async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'vane-okf-demo-'));
  try {
    await mkdir(join(root, 'docs'));
    const source = '---\ntype: Reference\nstatus: deprecated\nsuperseded_by: /current.md\nx-owner: retained\n---\nOriginal body\n';
    await writeFile(join(root, 'docs', 'old.md'), source);
    for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'okf-pack.yaml']) {
      await writeFile(join(root, name), `demo ${name}\n`);
    }
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
    git('-c', 'core.autocrlf=false', 'init', '--quiet');
    git('add', '.');
    git('-c', 'user.name=Vane Demo', '-c', 'user.email=demo@example.invalid', 'commit', '--quiet', '-m', 'fixture');
    const bytes = await readFile(join(root, 'docs', 'old.md'));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const card = await discoverProject(root);
    const document = parseOkfDocument({ packId: 'demo', relPath: 'docs/old.md', source: bytes });
    const bundle = parseOkfBundle({ packId: 'demo', documents: [
      { relPath: 'docs/old.md', source: bytes }, { relPath: 'current.md', source: '---\ntype: Reference\n---\nCurrent\n' },
    ] });
    const oversized = parseOkfDocument({ packId: 'demo', relPath: 'entry.md',
      source: `---\ntype: Reference\nx_console: {entry_node: true, layer: L2}\n---\n${'汉'.repeat(1366)}` });
    const unchanged = hash === document.sha256 && bytes.equals(await readFile(join(root, 'docs', 'old.md')));
    const clean = git('status', '--porcelain') === '';
    if (!unchanged || !clean || oversized.console.defaultInlineEligible) throw new Error('Read-only demo verification failed');
    console.log(JSON.stringify({ mode: card.mode, gitClean: clean, sourceShaUnchanged: unchanged,
      sha256: hash, discovered: { readme: card.readmePaths, docs: card.docsPaths, instructions: card.agentInstructionPaths,
        manifests: card.packManifestPaths }, replacement: bundle.replacements['docs/old'],
      oversizedEntry: oversized.console, warnings: oversized.warnings }, null, 2));
  } finally { await rm(root, { recursive: true, force: true }); }
}
await main();
