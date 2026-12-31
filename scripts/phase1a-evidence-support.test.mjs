import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { collectorEnvironment, commandFailed, nativeCounts } from './phase1a-evidence-support.mjs';

test('Path-only Windows inheritance reaches a real child with Node/Git/pnpm/PowerShell paths and Cargo first', () => {
  const inherited = { Path: 'C:\\Node;C:\\Git;C:\\pnpm;C:\\PowerShell', SystemRoot: 'C:\\Windows' };
  const result = collectorEnvironment(inherited, 'C:/Cargo/bin/cargo.exe', 'win32');
  assert.equal(result.Path, 'C:/Cargo/bin;C:\\Node;C:\\Git;C:\\pnpm;C:\\PowerShell');
  assert.equal(result.PATH, undefined);
  assert.deepEqual(inherited, { Path: 'C:\\Node;C:\\Git;C:\\pnpm;C:\\PowerShell', SystemRoot: 'C:\\Windows' });
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.env.PATH ?? process.env.Path)'], { env: result, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, result.Path);
});

test('PATH and duplicate Windows spellings preserve the effective inherited entry exactly once', () => {
  for (const inherited of [{ PATH: 'node;git;pnpm;pwsh' }, { Path: 'shadow', path: 'shadow2', PATH: 'node;git;pnpm;pwsh' }]) {
    const result = collectorEnvironment(inherited, 'C:/Cargo/bin/cargo.exe', 'win32');
    assert.deepEqual(Object.keys(result).filter(key => key.toUpperCase() === 'PATH'), ['PATH']);
    assert.equal(result.PATH, 'C:/Cargo/bin;node;git;pnpm;pwsh');
  }
});

test('POSIX PATH is case sensitive and absent PATH never guesses ambient tools', () => {
  assert.deepEqual(collectorEnvironment({ PATH: '/usr/bin:/bin', Path: '/unrelated' }, '/cargo/bin/cargo', 'darwin'), { PATH: '/cargo/bin:/usr/bin:/bin', Path: '/unrelated' });
  assert.equal(collectorEnvironment({}, '/cargo/bin/cargo', 'darwin').PATH, '/cargo/bin:');
});

test('a real PATH child resolves the selected Node directory before inherited tools', () => {
  const environment = collectorEnvironment({ ...process.env }, process.execPath, process.platform);
  const child = spawnSync('node --version', { env: environment, encoding: 'utf8', shell: true, windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), process.version);
  const key = Object.keys(environment).find(key => key.toUpperCase() === 'PATH');
  assert.equal(environment[key].split(process.platform === 'win32' ? ';' : ':')[0], dirname(process.execPath));
});

test('native summaries report all collected failures and ignored cases and zero collection fails', () => {
  assert.deepEqual(nativeCounts('test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\ntest result: FAILED. 8 passed; 12 failed; 1 ignored; 0 measured; 2 filtered out'), { passed: 12, failed: 12, skipped: 1, filtered: 2, collected: 25 });
  assert.equal(commandFailed({ exitCode: 0, counts: nativeCounts('test result: FAILED. 8 passed; 12 failed; 0 ignored; 0 measured; 0 filtered out') }), true);
  assert.equal(commandFailed({ exitCode: 0, zeroCollection: nativeCounts('compile only').collected === 0 }), true);
});

test('nonzero commands, missing program errors, and failed reports cannot become successful evidence', () => {
  for (const command of [{ exitCode: 1 }, { exitCode: null, error: 'ENOENT' }, { exitCode: 0, reportSuccess: false }, { exitCode: 0, zeroCollection: true }]) assert.equal(commandFailed(command), true);
  assert.equal(commandFailed({ exitCode: 0, reportSuccess: true, counts: { failed: 0 }, zeroCollection: false }), false);
});
