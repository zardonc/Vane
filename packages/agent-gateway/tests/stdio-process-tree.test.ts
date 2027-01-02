import { expect, test, vi } from 'vitest';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { StdioTransport } from '../src/index.js';

type Row = { ProcessId: number; ParentProcessId: number; CreationTicks?: string };
type Reader = {
  windowsInventory(inventory: 'tree' | 'ids', ids: readonly number[]): Promise<unknown>;
  windowsTree(root: number): Promise<number[]>;
  windowsProcessIds(ids: readonly number[]): Promise<ReadonlySet<number>>;
  terminateWindowsOwned(ids: readonly number[]): Promise<void>;
};
const row = (pid: number, parent: number, ticks: bigint): Row => ({ ProcessId: pid, ParentProcessId: parent, CreationTicks: String(ticks) });
function reader(rows: Row[]) {
  // The actual membership methods can be exercised without launching or killing a process.
  const transport = Object.create(StdioTransport.prototype) as Reader;
  transport.windowsInventory = async () => rows;
  return transport;
}

test('Windows stdio excludes old processes whose parent PID was reused', async () => {
  const transport = reader([row(10, 0, 500n), row(20, 10, 100n), row(30, 20, 600n), row(40, 10, 550n)]);
  expect((await transport.windowsTree(10)).sort((a, b) => a - b)).toEqual([10, 40]);
});

test('Windows stdio checks creation order at each descendant generation', async () => {
  const transport = reader([row(10, 0, 100n), row(20, 10, 500n), row(30, 20, 200n), row(40, 30, 600n), row(50, 20, 550n)]);
  expect((await transport.windowsTree(10)).sort((a, b) => a - b)).toEqual([10, 20, 50]);
});

test('Windows stdio preserves creation-time precision when excluding an older child', async () => {
  const birth = 639344282035803996n;
  const transport = reader([row(10, 0, birth), row(20, 10, birth - 1n), row(30, 10, birth + 1n)]);
  expect((await transport.windowsTree(10)).sort((a, b) => a - b)).toEqual([10, 30]);
});

test('Windows stdio rejects missing or invalid process creation identities', async () => {
  for (const rows of [
    [{ ProcessId: 10, ParentProcessId: 0 }],
    [{ ProcessId: 10, ParentProcessId: 0, CreationTicks: 'invalid' }],
    [row(10, 0, 0n)],
    [row(20, 10, 100n)],
  ]) await expect(reader(rows).windowsTree(10)).rejects.toThrow('cleanup_inspection_failed');
});

test('Windows stdio retains genuine descendants in an unordered inventory', async () => {
  const transport = reader([row(30, 20, 300n), row(20, 10, 200n), row(10, 0, 100n)]);
  expect((await transport.windowsTree(10)).sort((a, b) => a - b)).toEqual([10, 20, 30]);
});

test('Windows stdio rejects conflicting births without replacing its retained cohort', async () => {
  const transport = reader([row(10, 0, 100n), row(20, 10, 200n)]);
  await transport.windowsTree(10);
  transport.windowsInventory = async () => [row(10, 0, 100n), row(20, 10, 300n)];
  await expect(transport.windowsTree(10)).rejects.toThrow('cleanup_inspection_failed');
  transport.windowsInventory = async () => [row(20, 10, 200n)];
  expect([...(await transport.windowsProcessIds([20]))]).toEqual([20]);
  await expect(reader([row(10, 0, 100n), row(10, 0, 200n)]).windowsTree(10)).rejects.toThrow('cleanup_inspection_failed');
});

test('Windows stdio stops retaining an exited cohort member when its PID is reused', async () => {
  const transport = reader([row(10, 0, 100n), row(20, 10, 200n)]);
  await transport.windowsTree(10);
  transport.windowsInventory = async () => [row(20, 999, 300n)];
  expect([...(await transport.windowsProcessIds([20]))]).toEqual([]);
});

test('Windows stdio keeps a present cohort member and rejects unknown verification identity', async () => {
  const transport = reader([row(10, 0, 100n), row(20, 10, 200n)]);
  await transport.windowsTree(10);
  transport.windowsInventory = async () => [row(20, 10, 200n)];
  expect([...(await transport.windowsProcessIds([20]))]).toEqual([20]);
  transport.windowsInventory = async () => [{ ProcessId: 20 }];
  await expect(transport.windowsProcessIds([20])).rejects.toThrow('cleanup_inspection_failed');
});

test.skipIf(process.platform !== 'win32')('Windows stdio reads creation identities from fresh OS inventories', async () => {
  const transport = Object.create(StdioTransport.prototype) as Reader;
  expect(await transport.windowsTree(process.pid)).toContain(process.pid);
  expect((await transport.windowsProcessIds([process.pid])).has(process.pid)).toBe(true);
});

test.skipIf(process.platform !== 'win32')('Windows stdio termination leaves a different birth alive and stops the captured generation', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("ready");setInterval(()=>{},1000)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  try {
    await once(child.stdout!, 'data');
    const stale = reader([row(child.pid!, 0, 100n)]);
    await stale.windowsTree(child.pid!);
    await stale.terminateWindowsOwned([child.pid!]);
    expect(child.exitCode).toBeNull();
    process.kill(child.pid!, 0);
    const current = Object.create(StdioTransport.prototype) as Reader;
    const owned = await current.windowsTree(child.pid!);
    expect(owned).toContain(child.pid!);
    await current.terminateWindowsOwned(owned);
    await closed;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});

test.skipIf(process.platform !== 'win32')('Windows stdio stops a descendant created after the initial capture', async () => {
  const child = fork('-e', [`process.on('message',()=>{const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore',env:{...process.env,NODE_OPTIONS:''}});process.send({pid:child.pid});});setInterval(()=>{},1000)`],
    { windowsHide: true, silent: true, execArgv: [], env: { ...process.env, NODE_OPTIONS: '' } });
  const closed = once(child, 'close');
  const transport = Object.create(StdioTransport.prototype) as Reader;
  const lateOwner = Object.create(StdioTransport.prototype) as Reader;
  let latePid: number | undefined;
  try {
    await once(child, 'spawn');
    const owned = await transport.windowsTree(child.pid!);
    const spawned = once(child, 'message');
    child.send({ spawn: true });
    const [message] = await spawned as [{ pid: number }];
    latePid = message.pid;
    expect(owned).not.toContain(latePid);
    process.kill(latePid, 0);
    await lateOwner.windowsTree(latePid);
    await transport.terminateWindowsOwned(owned);
    await closed;
    expect(() => process.kill(latePid!, 0)).toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (latePid) await lateOwner.terminateWindowsOwned([latePid]).catch(() => {});
    await closed;
  }
});

test.skipIf(process.platform !== 'win32')('Windows stdio retries retained generations after partial termination exits the root', async () => {
  const transport = new StdioTransport({ command: process.execPath,
    args: ['-e', 'const child=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{detached:true,stdio:"ignore",env:{...process.env,NODE_OPTIONS:""}});child.on("spawn",()=>process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n"));setInterval(()=>{},1000)'],
    env: { ...process.env, NODE_OPTIONS: '' },
  }, process.cwd());
  const state = transport as unknown as Reader & { child: ChildProcess };
  const input = transport.stream.readable.getReader();
  let owned: number[] = [];
  let interruption: ReturnType<typeof vi.spyOn> | undefined;
  try {
    expect((await input.read()).value).toMatchObject({ method: 'ready' });
    owned = await state.windowsTree(transport.processId!);
    const rootClosed = once(state.child, 'close');
    interruption = vi.spyOn(state, 'terminateWindowsOwned').mockImplementationOnce(async () => {
      state.child.kill('SIGKILL');
      await rootClosed;
      throw new Error('cleanup_failed');
    });
    await expect(transport.close()).rejects.toThrow('cleanup_failed');
    interruption.mockRestore();
    expect(owned.some(pid => { if (pid === transport.processId) return false; try { process.kill(pid, 0); return true; } catch { return false; } })).toBe(true);
    await transport.close();
    for (const pid of owned) expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    interruption?.mockRestore();
    if (owned.length) await state.terminateWindowsOwned(owned).catch(() => {});
    await transport.close().catch(() => {});
    input.releaseLock();
  }
});

test.skipIf(process.platform !== 'win32')('Windows stdio acknowledges completed traversal of an exited captured generation', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("ready");setInterval(()=>{},1000)'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  const transport = Object.create(StdioTransport.prototype) as Reader;
  try {
    await once(child.stdout!, 'data');
    const owned = await transport.windowsTree(child.pid!);
    expect(owned).toContain(child.pid!);
    child.kill();
    await closed;
    await expect(transport.terminateWindowsOwned(owned)).resolves.toBeUndefined();
    expect((transport as Reader & { windowsTerminationUncertain?: boolean }).windowsTerminationUncertain).toBeUndefined();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});

test.skipIf(process.platform !== 'win32')('Windows stdio fails closed when an explicit nativeBinary does not exist', async () => {
  const transport = new StdioTransport({
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)'],
    nativeBinary: 'C:\\vane-missing-native-helper\\vane-mcp.exe',
  }, process.cwd());
  const cleaner = Object.create(StdioTransport.prototype) as Reader;
  const input = transport.stream.readable.getReader();
  let owned: number[] = [];
  try {
    expect((await input.read()).value).toMatchObject({ method: 'ready' });
    owned = await cleaner.windowsTree(transport.processId!);
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
    process.kill(transport.processId!, 0);
    await expect(transport.send({ method: 'must_remain_fenced' })).rejects.toThrow('transport_closed');
  } finally {
    if (owned.length) await cleaner.terminateWindowsOwned(owned).catch(() => {});
    input.releaseLock();
  }
});
