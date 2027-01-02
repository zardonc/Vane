import { afterEach, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';

const query = vi.hoisted(() => ({
  mode: 'normal' as 'normal' | 'empty' | 'stderr' | 'query_failure',
  fallbackOnly: false,
  pauseNext: undefined as { started(): void; released: Promise<void> } | undefined,
}));

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const { promisify } = await import('node:util');
  const execute = promisify(actual.execFile);
  const execFile = vi.fn(actual.execFile);
  Object.defineProperty(execFile, promisify.custom, {
    value: async (file: string, args: readonly string[], options: {
      windowsHide: boolean; timeout: number; maxBuffer: number;
    }) => {
      const selected = !query.fallbackOnly || args.some(arg => arg.includes('Select-Object ProcessId,CreationTicks')) || (args[0] === 'process' && args[1] === 'ids');
      const mode = query.mode, pause = query.pauseNext; query.pauseNext = undefined;
      if(pause){pause.started();await pause.released;}
      if (selected && mode === 'stderr') {
        return { stdout: '[]\r\n', stderr: 'CIM_QUERY_UNAVAILABLE\r\n' };
      }
      if (selected && mode === 'empty') return { stdout: '[]\r\n', stderr: '' };
      const command = selected && mode === 'query_failure'
        ? (args[0] === 'process' ? ['process', 'invalid-query'] : args.map(arg => arg.replace('Get-CimInstance Win32_Process', 'Get-CimInstance VaneReviewMissingClass')))
        : args;
      return execute(file, command, options);
    },
  });
  return { ...actual, execFile };
});

import { StdioTransport } from '../src/index.js';
import { alive } from './owned-processes.js';

type Inventory = {
  windowsProcessIds(): Promise<ReadonlySet<number>>;
  windowsTree(root: number): Promise<number[]>;
};
const inventory = StdioTransport.prototype as unknown as Inventory;
const windowsTest = test.skipIf(process.platform !== 'win32');

afterEach(() => {
  query.mode = 'normal';
  query.fallbackOnly = false;
  query.pauseNext = undefined;
  vi.restoreAllMocks();
});

test.each(['windowsProcessIds', 'windowsTree'] as const)('%s rejects error output accompanying an empty JSON inventory', async method => {
  query.mode = 'stderr';
  await expect(inventory[method](process.pid)).rejects.toThrow('cleanup_inspection_failed');
});

test('successful empty inventory output remains distinct from query failure', async () => {
  query.mode = 'empty';
  expect([...(await inventory.windowsProcessIds())]).toEqual([]);
  expect(await inventory.windowsTree(process.pid)).toEqual([process.pid]);
});

test('a later inspection obtains a fresh snapshot instead of reusing an already started query', async () => {
  let started!: () => void, release!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  query.mode = 'empty'; query.pauseNext = { started, released };
  const earlier = inventory.windowsProcessIds();
  await running;
  query.mode = 'stderr';
  const later = inventory.windowsProcessIds();
  release();
  await expect(later).rejects.toThrow('cleanup_inspection_failed');
  expect([...(await earlier)]).toEqual([]);
});

windowsTest.each(['windowsProcessIds', 'windowsTree'] as const)('%s rejects a real nonterminating CIM query failure', async method => {
  query.mode = 'query_failure';
  await expect(inventory[method](process.pid)).rejects.toThrow('cleanup_inspection_failed');
});

windowsTest('successful CIM queries retain the live process in both inventories', async () => {
  expect((await inventory.windowsProcessIds()).has(process.pid)).toBe(true);
  expect(await inventory.windowsTree(process.pid)).toContain(process.pid);
});

windowsTest('close can retry a failed initial inventory without losing ownership or reopening input', async () => {
  const transport = new StdioTransport({ command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)'],
  }, process.cwd());
  const reader = transport.stream.readable.getReader();
  try {
    expect((await reader.read()).value).toMatchObject({ method: 'ready' });
    query.mode = 'stderr';
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
    expect(alive(transport.processId!)).toBe(true);
    await expect(transport.send({ method: 'must_remain_fenced' })).rejects.toThrow('transport_closed');
    query.mode = 'normal';
    await Promise.all([transport.close(), transport.close()]);
    expect(alive(transport.processId!)).toBe(false);
  } finally {
    query.mode = 'normal';
    await transport.close().catch(() => {});
    reader.releaseLock();
  }
});

windowsTest('a root lost after failed inventory cannot turn an unknown cohort into successful cleanup', async () => {
  const transport = new StdioTransport({ command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)'],
  }, process.cwd());
  const reader = transport.stream.readable.getReader();
  try {
    expect((await reader.read()).value).toMatchObject({ method: 'ready' });
    query.mode = 'stderr';
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
    execFileSync('taskkill.exe', ['/pid', String(transport.processId), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    await new Promise(resolve => setTimeout(resolve, 100));
    query.mode = 'normal';
    await expect(transport.close()).rejects.toMatchObject({ message: 'cleanup_inspection_failed',
      cause: { reason: 'ownership_lost_before_capture' } });
  } finally {
    query.mode = 'normal';
    await transport.close().catch(() => {});
    reader.releaseLock();
  }
});

windowsTest.each(['stderr', 'query_failure'] as const)('close rejects an inaccessible owned PID when its fallback query reports %s', async mode => {
  const transport = new StdioTransport({
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)'],
  }, process.cwd());
  const reader = transport.stream.readable.getReader();
  const kill = process.kill.bind(process);
  let probe: ReturnType<typeof vi.spyOn> | undefined;
  try {
    expect((await reader.read()).value).toMatchObject({ method: 'ready' });
    query.mode = mode;
    query.fallbackOnly = true;
    probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0 && pid === transport.processId) {
        throw Object.assign(new Error('owned PID is inaccessible'), { code: 'EPERM' });
      }
      return kill(pid, signal);
    });
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
  } finally {
    probe?.mockRestore();
    query.mode = 'normal';
    await transport.close().catch(() => {});
    reader.releaseLock();
  }
  expect(alive(transport.processId!)).toBe(false);
});
