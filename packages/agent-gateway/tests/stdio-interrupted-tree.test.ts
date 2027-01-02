import { expect, test, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const interruption = vi.hoisted(() => ({ nextTraversal: false, beforeTraversal: false, absentCohort: false }));
vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const { promisify } = await import('node:util');
  const execute = promisify(actual.execFile);
  const execFile = vi.fn(actual.execFile);
  Object.defineProperty(execFile, promisify.custom, {
    value: async (file: string, args: readonly string[], options: object) => {
      const isTerminate = args.some(arg => arg.includes('$p.Kill($true)')) || (args[0] === 'process' && args[1] === 'terminate');
      if (interruption.beforeTraversal && isTerminate) {
        interruption.beforeTraversal = false;
        throw new Error('failed_before_tree_traversal');
      }
      if (interruption.absentCohort && isTerminate) {
        interruption.absentCohort = false;
        // A confirmed absent old cohort makes a retry a successful no-op.
        return { stdout: '', stderr: '' };
      }
      if (interruption.nextTraversal && isTerminate) {
        interruption.nextTraversal = false;
        if (args[0] === 'process' && args[1] === 'terminate') {
          const pids = args.slice(2).map(spec => Number(spec.split(':')[0])).filter(pid => Number.isSafeInteger(pid) && pid > 0);
          for (const pid of pids) {
            try { process.kill(pid, 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
          }
          const deadline = Date.now() + 2000;
          for (const pid of pids) {
            while (Date.now() < deadline) {
              try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') break; throw error; }
              await new Promise<void>(done => setTimeout(done, 10));
            }
          }
        } else {
          // Drive the real handle-bound termination, then interrupt before the
          // recursive descendant visit. The captured cohort really exits.
          await execute(file, args.map(arg => arg.replace('$p.Kill($true)', '$p.Kill()')), options);
        }
        throw Object.assign(new Error('interrupted_tree_traversal'), { killed: true });
      }
      return execute(file, args, options);
    },
  });
  return { ...actual, execFile };
});

import { StdioTransport } from '../src/index.js';
type Ownership = {
  windowsTree(root: number): Promise<number[]>;
  terminateWindowsOwned(ids: readonly number[]): Promise<void>;
};

test.skipIf(process.platform !== 'win32')('Windows stdio keeps unknown cleanup fenced when interrupted traversal loses a late descendant', async () => {
  const directory = resolve('target/stdio-interrupted-tree', randomUUID());
  mkdirSync(directory, { recursive: true });
  const trigger = resolve(directory, 'spawn'), receipt = resolve(directory, 'descendant.json');
  const provider = `const fs=require('node:fs');const [trigger,receipt]=process.argv.slice(1);`
    + `const timer=setInterval(()=>{if(!fs.existsSync(trigger))return;clearInterval(timer);`
    + `const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],`
    + `{detached:true,stdio:'ignore',env:{...process.env,NODE_OPTIONS:''}});`
    + `child.on('spawn',()=>fs.writeFileSync(receipt,JSON.stringify({pid:child.pid})));},10);`
    + `process.stdout.write(JSON.stringify({method:'ready',params:{}})+String.fromCharCode(10));`;
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', provider, trigger, receipt],
    env: { ...process.env, NODE_OPTIONS: '' },
  }, process.cwd());
  const state = transport as unknown as Ownership;
  const lateOwner = Object.create(StdioTransport.prototype) as Ownership;
  const input = transport.stream.readable.getReader();
  let latePid: number | undefined;
  let captured: number[] = [];
  let capture: ReturnType<typeof vi.spyOn> | undefined;
  try {
    expect((await input.read()).value).toMatchObject({ method: 'ready' });
    const tree = state.windowsTree.bind(state);
    capture = vi.spyOn(state, 'windowsTree').mockImplementationOnce(async root => {
      const owned = await tree(root);
      captured = owned;
      writeFileSync(trigger, 'spawn');
      while (!existsSync(receipt)) await new Promise<void>(done => setTimeout(done, 10));
      latePid = (JSON.parse(readFileSync(receipt, 'utf8')) as { pid: number }).pid;
      expect(owned).not.toContain(latePid);
      interruption.nextTraversal = true;
      return owned;
    });
    await expect(transport.close()).rejects.toThrow('cleanup_failed');
    capture.mockRestore();
    expect(latePid).toBeDefined();
    process.kill(latePid!, 0);
    await lateOwner.windowsTree(latePid!);
    for (const pid of captured) expect(() => process.kill(pid, 0)).toThrow();
    interruption.absentCohort = true;
    await expect(transport.close()).rejects.toMatchObject({ message: 'cleanup_inspection_failed',
      cause: { reason: 'ownership_lost_during_termination' } });
    process.kill(latePid!, 0);
  } finally {
    interruption.nextTraversal = false;
    interruption.beforeTraversal = false;
    interruption.absentCohort = false;
    capture?.mockRestore();
    if (latePid) await lateOwner.terminateWindowsOwned([latePid]);
    await transport.close().catch(() => {});
    input.releaseLock();
  }
});

test.skipIf(process.platform !== 'win32')('Windows stdio recaptures a live supervisor after traversal failed before termination', async () => {
  const provider = `process.stdout.write(JSON.stringify({method:'ready',params:{}})+String.fromCharCode(10));setInterval(()=>{},1000)`;
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', provider],
    env: { ...process.env, NODE_OPTIONS: '' },
  }, process.cwd());
  const input = transport.stream.readable.getReader();
  try {
    expect((await input.read()).value).toMatchObject({ method: 'ready' });
    interruption.beforeTraversal = true;
    await expect(transport.close()).rejects.toThrow('cleanup_failed');
    process.kill(transport.processId!, 0);
    await expect(transport.send({ method: 'must_remain_closed' })).rejects.toThrow('transport_closed');
    await transport.close();
    expect(() => process.kill(transport.processId!, 0)).toThrow();
  } finally {
    interruption.beforeTraversal = false;
    await transport.close().catch(() => {});
    input.releaseLock();
  }
});
