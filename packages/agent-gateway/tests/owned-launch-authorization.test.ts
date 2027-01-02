import { mkdtemp, realpath, readFile, mkdir, access, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { NativeRuntimePlatform } from '../src/runtime/platform.js';
import { StdioTransport } from '../src/drivers/stdio/transport.js';

test.skipIf(process.platform !== 'win32')('owned stdio authorizes the approved provider before its fixed native supervisor adapter', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vane-owned-launch-approval-')));
  const args = ['-e', "console.log(JSON.stringify({method:'approved_ready'}));setInterval(()=>{},1000)"];
  const identity = { workspaceId: 'w', ownerIncarnation: 'owner', runId: 'run', runEpoch: 1,
    expectedTurnId: 'turn', requirementRevision: 1 };
  const admissions: { command: string; args: readonly string[] }[] = [];
  const platform = new NativeRuntimePlatform(resolve(process.env.VANE_NATIVE_BINARY ?? 'target/debug/vane-mcp.exe'), [], async request => {
    admissions.push({ command: request.command, args: [...(request.args ?? [])] });
    return request.command === process.execPath && JSON.stringify(request.args) === JSON.stringify(args);
  });
  const transport = new StdioTransport({ command: process.execPath, args, owned: { platform, request: {
    operationId: identity.runId, ownerIncarnation: identity.ownerIncarnation, workspaceId: identity.workspaceId,
    executionIdentity: identity, recordPath: join(root, 'owner.json'), command: process.execPath, args,
    cwd: root, mode: 'cooperative', purpose: 'code_write',
  } } }, root);
  const reader = transport.stream.readable.getReader();
  try {
    expect((await reader.read()).value).toMatchObject({ method: 'approved_ready' });
    expect(admissions).toEqual([{ command: process.execPath, args }]);
    await transport.close();
    expect(JSON.parse(await readFile(join(root, 'owner.json'), 'utf8')).writerStopped).toBe(true);
  } finally { await transport.close().catch(() => {}); reader.releaseLock(); }
});

test.skipIf(process.platform !== 'win32').each(['command', 'arguments', 'cwd', 'environment'] as const)('fixed native supervisor rejects changed forwarded %s before spawning', async kind => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vane-owned-relay-approval-')));
  const foreign = join(root, 'foreign'); await mkdir(foreign);
  const marker = 'unapproved-provider-started';
  const writesMarker = `require('fs').writeFileSync(${JSON.stringify(marker)},'started');setInterval(()=>{},1000)`;
  const args = ['-e', kind === 'arguments' || kind === 'environment' ? 'setInterval(()=>{},1000)' : writesMarker];
  const preload = join(root, 'preload.cjs'); await writeFile(preload, `require('fs').writeFileSync(${JSON.stringify(join(root, marker))},'started')`);
  const identity = { workspaceId: 'w', ownerIncarnation: 'owner', runId: 'run', runEpoch: 1,
    expectedTurnId: 'turn', requirementRevision: 1 };
  const request = { operationId: identity.runId, ownerIncarnation: identity.ownerIncarnation,
    workspaceId: identity.workspaceId, executionIdentity: identity, recordPath: join(root, 'owner.json'),
    command: process.execPath, args, cwd: root, mode: 'cooperative' as const, purpose: 'code_write' as const };
  const platform = new NativeRuntimePlatform(resolve(process.env.VANE_NATIVE_BINARY ?? 'target/debug/vane-mcp.exe'), [], async input =>
    input.command === request.command && JSON.stringify(input.args) === JSON.stringify(args));
  const token = randomUUID(); let socket: Socket | undefined; let resolveClosed!: () => void;
  const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
  const server = createServer(peer => {
    socket = peer; peer.setEncoding('utf8'); peer.on('error', () => {}); peer.on('close', resolveClosed);
    let buffer = '';
    peer.on('data', chunk => {
      buffer += chunk; const end = buffer.indexOf('\n'); if (end < 0) return;
      peer.removeAllListeners('data');
      const handshake = JSON.parse(buffer.slice(0, end)) as { token: string };
      expect(handshake.token).toBe(token);
      peer.write(JSON.stringify({ command: kind === 'command' ? process.execPath.toUpperCase() : process.execPath,
        args: kind === 'arguments' ? ['-e', writesMarker] : args, cwd: kind === 'cwd' ? foreign : root,
        env: kind === 'environment' ? { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` } : process.env }) + '\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('listener_missing');
  let runtime: Awaited<ReturnType<NativeRuntimePlatform['startStdio']>> | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    runtime = await platform.startStdio(request, { port: address.port, token }); await runtime.release();
    await Promise.race([closed, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('relay_did_not_close')), 5000); })]);
    await expect(access(join(kind === 'cwd' ? foreign : root, marker))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await runtime.stop({ graceMs: 0, deadlineMs: 5000 })).writerStopped).toBe(true);
    stopped = true;
  } finally {
    if (timer) clearTimeout(timer); socket?.destroy(); server.close();
    if (runtime) { if (!stopped) await runtime.stop({ graceMs: 0, deadlineMs: 5000 }).catch(() => {}); await runtime.close().catch(() => {}); }
  }
});

test('the fixed stdio adapter requires provider authorization before launching native ownership', async () => {
  const platform = new NativeRuntimePlatform('must-not-launch');
  const identity = { workspaceId: 'w', ownerIncarnation: 'owner', runId: 'run', runEpoch: 1,
    expectedTurnId: 'turn', requirementRevision: 1 };
  await expect(platform.startStdio({ operationId: identity.runId, ownerIncarnation: identity.ownerIncarnation,
    workspaceId: identity.workspaceId, executionIdentity: identity, recordPath: 'unused', command: process.execPath,
    args: [], cwd: process.cwd(), mode: 'cooperative', purpose: 'code_write' }, { port: 12345, token: 'unused' })).rejects.toThrow('CODE_WRITE_DISABLED');
});
