import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

/** The OS handle is held by the single native binary until explicit release/EOF. */
export async function acquireDataDir(binary: string, path: string): Promise<{ release(): Promise<void>; onLost(listener: () => void): void }> {
  return acquireNativeLock(binary,path,'data_dir');
}
export async function acquireTarget(binary:string,path:string) {
  return acquireNativeLock(binary,path,'target');
}
async function acquireNativeLock(binary:string,path:string,kind:'data_dir'|'target'):Promise<{release():Promise<void>;onLost(listener:()=>void):void}> {
  const child = spawn(binary, ['lock'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  const operationId = randomUUID(), ownerIncarnation = randomUUID();
  const lines = createInterface({ input: child.stdout });
  const completion = new Promise<void>(resolve => child.once('close', () => resolve()));
  let released = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('NATIVE_LOCK_TIMEOUT')); }, 4000);
      child.once('error', () => { clearTimeout(timer); reject(new Error('NATIVE_LOCK_UNAVAILABLE')); });
      child.once('close', () => { clearTimeout(timer); reject(new Error('NATIVE_LOCK_LOST')); });
      lines.on('line', line => {
        try {
          const message = JSON.parse(line) as { type: string; operationId: string; code?: string };
          if (message.operationId !== operationId) return;
          if (message.type === 'acquired') { clearTimeout(timer); resolve(); }
          else if (message.type === 'error') { clearTimeout(timer); reject(new Error(message.code === 'deadline' ? 'DAEMON_BUSY' : `NATIVE_LOCK_${message.code ?? 'ERROR'}`)); }
        } catch { clearTimeout(timer); reject(new Error('NATIVE_LOCK_PROTOCOL')); }
      });
      child.stdin.write(JSON.stringify({ type: 'acquire', operationId, ownerIncarnation, deadline: Date.now() + 3000,
        kind, path, mode: 'exclusive' }) + '\n');
    });
  } catch (error) { child.stdin.end(); child.kill(); await completion; lines.close(); throw error; }
  return {
    onLost: listener => { if(child.exitCode!==null||child.signalCode!==null)listener();else child.once('close', () => { if (!released) listener(); }); },
    release: async () => {
      if (released) return;
      released = true;
      child.stdin.end(JSON.stringify({ type: 'release', operationId, ownerIncarnation }) + '\n');
      const timer=setTimeout(()=>child.kill(),3000);
      await completion;clearTimeout(timer);lines.close();
    },
  };
}
