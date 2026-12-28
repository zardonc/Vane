import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { CodexAppServerDriver, type NormalizedAgentEvent } from '../src/index.js';
import { sanitize } from '../src/probe/recording.js';
import { alive, ownedTree } from './owned-processes.js';
const execute = promisify(execFile);
async function hashes(): Promise<string[]> {
  return Promise.all([join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml'), join(homedir(), '.gemini/settings.json')].map(async (path) => {
    try { return createHash('sha256').update(await readFile(path)).digest('hex'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
      // eslint-disable-next-line preserve-caught-error -- Private filesystem paths must not escape this boundary.
      throw new Error('config_hash_failed');
    }
  }));
}
test.skipIf(process.env.VANE_LIVE_AGENT_TEST !== '1')('installed Codex performs exactly one read-only question with normalized events and zero residual owned processes', async () => {
  const before = await hashes();
  let command = 'codex';
  let args = ['app-server', '--stdio'];
  if (process.platform === 'win32') {
    const resolved = await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Command codex.ps1 -ErrorAction Stop).Source'], { windowsHide: true, timeout: 5000 });
    command = 'pwsh.exe'; args = ['-NoProfile', '-NonInteractive', '-File', resolved.stdout.trim(), ...args];
  }
  let root = 0;
  const driver = new CodexAppServerDriver({ command, args, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', timeoutMs: 45_000, onProcessStarted: (pid) => { root = pid; } });
  const events: NormalizedAgentEvent[] = [];
  let owned: number[] = [];
  let failure: string | undefined;
  let session;
  try {
    session = await driver.startSession({ taskId: 'live-read-only', runnerId: 'live-codex', cwd: process.cwd() });
    const turn = await driver.startTurn(session, { identity: { workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: 'live-run', runEpoch: 1, expectedTurnId: 'live-turn', requirementRevision: 1 },
      prompt: 'Reply with OK only. Do not use tools, read files, write files, or execute commands.' });
    for await (const event of turn.events) events.push(event);
    owned = await ownedTree(root);
  } catch { failure = 'live_driver_failed'; }
  finally {
    if (session) { try { await driver.closeSession(session); } catch { failure = 'live_cleanup_failed'; } }
  }
  const after = await hashes();
  const residual = [...new Set([root, ...owned])].filter((pid) => pid > 0 && alive(pid));
  const configUnchanged = before.every((hash, index) => hash === after[index]);
  const final = events.at(-1);
  const ok = !failure && final?.type === 'turn_completed' && final.status === 'completed' && events.some((event) => event.type === 'text_delta') && residual.length === 0 && configUnchanged;
  const sample = { source: 'real-installed-cli', driver: 'codex', modelCalls: 1, ok, failure, configUnchanged, configHashes: { before, after }, ownedProcessCount: owned.length, residualOwnedProcesses: residual.length, events: sanitize(events) };
  await mkdir('target/driver-evidence', { recursive: true });
  await writeFile('target/driver-evidence/live-codex.json', JSON.stringify(sample, null, 2) + '\n');
  console.log(JSON.stringify(sample));
  expect(ok, 'Inspect sanitized target/driver-evidence/live-codex.json; do not retry with other tools or credentials.').toBe(true);
}, 75_000);
