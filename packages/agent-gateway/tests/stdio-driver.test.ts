import { expect, test } from 'vitest';
import { CodexAppServerDriver, StdioTransport } from '../src/index.js';
import { alive, ownedTree } from './owned-processes.js';

test.each([
  ['malformed JSON', 'process.stdout.write("secret-invalid\\n")'],
  ['invalid envelope', 'process.stdout.write("[]\\n")'],
  ['oversized line', 'process.stdout.write("x".repeat(262145))'],
  ['notification flood', 'for(let i=0;i<4097;i++) process.stdout.write(JSON.stringify({method:"synthetic",params:{}})+"\\n")'],
])('bounded stdio rejects %s and removes its owned supervisor', async (_, script) => {
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', script] }, process.cwd());
  const failure = await transport.failure;
  expect(failure.message).toMatch(/invalid_message|message_too_large|transport_limit/);
  expect(failure.message).not.toContain('secret');
  await transport.close();
  expect(alive(transport.processId!)).toBe(false);
});
test('startup failure and stalled handshakes have safe errors and bounded cleanup', async () => {
  for (const options of [{ command: 'vane-synthetic-missing-executable' }, { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }]) {
    let pid = 0;
    const driver = new CodexAppServerDriver({ ...options, timeoutMs: 400, onProcessStarted: (value) => { pid = value; } });
    await expect(driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: process.cwd() })).rejects.toThrow(/transport_failed|request_timeout/);
    expect(alive(pid)).toBe(false);
  }
});
test('successful transport close removes every captured owned process', async () => {
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(() => {},1000)'] }, process.cwd());
  const reader = transport.stream.readable.getReader();
  expect((await reader.read()).value).toMatchObject({ method: 'ready' });
  const owned = await ownedTree(transport.processId!);
  await transport.close();
  expect(owned.filter(alive)).toEqual([]);
  reader.releaseLock();
});

test('concurrent close callers wait until the captured provider and grandchild tree is gone', async () => {
  for (let sample = 0; sample < 3; sample++) {
    const script = 'require("node:child_process").spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"ignore"});'
      + 'setTimeout(() => process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n"),50);setInterval(() => {},1000)';
    const transport = new StdioTransport({ command: process.execPath, args: ['-e', script] }, process.cwd());
    const reader = transport.stream.readable.getReader();
    try {
      expect((await reader.read()).value).toMatchObject({ method: 'ready' });
      const owned = await ownedTree(transport.processId!);
      if (process.platform === 'win32') expect(owned.length).toBeGreaterThanOrEqual(3);
      await Promise.all([transport.close(), transport.close()]);
      expect(owned.filter(alive)).toEqual([]);
    } finally { await transport.close(); reader.releaseLock(); }
  }
});
