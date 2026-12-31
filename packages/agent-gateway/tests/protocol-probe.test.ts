import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/probe/cli.ts', import.meta.url));
const peer = fileURLToPath(new URL('./stdio-peer.ts', import.meta.url));

async function probe(mode: string) {
  return exec(process.execPath, ['--import', 'tsx', cli, '--controlled', mode, '--',
    process.execPath, '--import', 'tsx', peer, mode], { windowsHide: true, timeout: 10_000 });
}

test('bounded CLI correlates out-of-order responses across fragmented NDJSON', async () => {
  const { stdout } = await probe('correlation');
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, responses: [{ result: { ordinal: 1 } }, { result: { ordinal: 2 } }] });
});

test('bounded CLI rejects a JSON value that is not an RPC message', async () => {
  await expect(probe('invalid')).rejects.toMatchObject({ stdout: expect.stringContaining('invalid_message') });
});

test('bounded CLI rejects an oversized notification instead of retaining it', async () => {
  await expect(probe('oversized')).rejects.toMatchObject({ stdout: expect.stringContaining('message_too_large') });
});

test('recording output preserves structure and removes arbitrary secrets and local paths', async () => {
  const { stdout } = await probe('sensitive');
  expect(stdout).not.toMatch(/secret-value|private-user|private-model/);
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, responses: expect.arrayContaining([{ jsonrpc: '2.0', id: 1,
    result: { tokenUsage: { totalTokens: 42 }, text: '[redacted]', apiKey: '[redacted]', model: '[redacted]' } }]) });
});

test('recording output removes sensitive containers and aliases correlated IDs', async () => {
  const { stdout } = await probe('containers');
  expect(stdout).not.toMatch(/secret-value|private-user|123456/);
  const record = JSON.parse(stdout) as { responses: { result: { threadId: string; rootTurnId: string; env: unknown } }[] };
  expect(record.responses[0]!.result).toMatchObject({ threadId: 'id-1', rootTurnId: 'id-1', env: '[redacted]' });
});

test('real installed CLI probes require explicit opt-in before spawning', async () => {
  await expect(exec(process.execPath, ['--import', 'tsx', cli, '--live', 'codex'], { windowsHide: true }))
    .rejects.toMatchObject({ stdout: expect.stringContaining('opt_in_required') });
});

test.each(['malformed', 'timeout', 'exit', 'rpc-error'])('bounded CLI fails and cleans up a %s peer', async (mode) => {
  const expected = { malformed: 'invalid_message', timeout: 'probe_timeout', exit: 'child_exited', 'rpc-error': 'rpc_error' }[mode];
  await expect(probe(mode)).rejects.toMatchObject({ stdout: expect.stringContaining(expected!) });
});

test('CLI cleans the peer descendant process on successful completion', async () => {
  const { stdout } = await probe('descendant');
  const result = JSON.parse(stdout) as { responses: { result: { childPid: number } }[] };
  expect(() => process.kill(result.responses[0]!.result.childPid, 0)).toThrow();
});

test('CLI cleans descendant processes after the probe deadline expires', async () => {
  const failure = await probe('descendant-timeout').catch((error: unknown) => error) as { stdout: string };
  const record = JSON.parse(failure.stdout) as { recording: { method?: string; params?: { childPid: number } }[] };
  const pid = record.recording.find((message) => message.method === 'probe/child')!.params!.childPid;
  expect(() => process.kill(pid, 0)).toThrow();
});

test('CLI cleans descendants when the stdio peer exits unexpectedly', async () => {
  const failure = await probe('descendant-exit').catch((error: unknown) => error) as { stdout: string };
  const record = JSON.parse(failure.stdout) as { recording: { method?: string; params?: { childPid: number } }[] };
  const pid = record.recording.find((message) => message.method === 'probe/child')!.params!.childPid;
  try { expect(() => process.kill(pid, 0)).toThrow(); }
  finally { try { process.kill(pid); } catch { /* Already cleaned. */ } }
});

test('CLI descendant cleanup after provider exit preserves an unrelated live process', async () => {
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  try {
    await once(unrelated,'spawn');
    const failure=await probe('descendant-exit').catch((error:unknown)=>error) as {stdout:string};
    const record=JSON.parse(failure.stdout) as {recording:{method?:string;params?:{childPid:number}}[]};
    const pid=record.recording.find(message=>message.method==='probe/child')!.params!.childPid;
    expect(()=>process.kill(pid,0)).toThrow();
    expect(unrelated.exitCode).toBeNull();expect(unrelated.signalCode).toBeNull();
    expect(()=>process.kill(unrelated.pid!,0)).not.toThrow();
  } finally {
    const closed=once(unrelated,'close');unrelated.kill();await closed;
  }
});

test('a server request cannot satisfy an outbound request with the same ID', async () => {
  const { stdout } = await probe('server-request');
  expect(JSON.parse(stdout)).toMatchObject({ responses: [{ id: 1, result: { ordinal: 1 } }, { id: 2, result: { ordinal: 2 } }] });
});

test('bounded CLI rejects a flood of individually valid messages', async () => {
  await expect(probe('flood')).rejects.toMatchObject({ stdout: expect.stringContaining('recording_limit') });
});

test('probe CLI discovers the controlled read-only MCP tool', async () => {
  const mcp = fileURLToPath(new URL('../src/probe/mcp-peer.ts', import.meta.url));
  const { stdout } = await exec(process.execPath, ['--import', 'tsx', cli, '--controlled', 'mcp', '--',
    process.execPath, '--import', 'tsx', mcp], { windowsHide: true, timeout: 10_000 });
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, responses: expect.arrayContaining([
    expect.objectContaining({ result: expect.objectContaining({ tools: [expect.objectContaining({ inputSchema: { type: 'object', properties: {}, additionalProperties: false } })] }) }),
  ]) });
});
