import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
export async function ownedTree(root: number): Promise<number[]> {
  if (process.platform !== 'win32') return [root];
  const { stdout } = await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId)'], { windowsHide: true, timeout: 5000 });
  const processes = JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number }[];
  const owned = new Set([root]);
  for (let changed = true; changed;) {
    changed = false;
    for (const item of processes) if (owned.has(item.ParentProcessId) && !owned.has(item.ProcessId)) { owned.add(item.ProcessId); changed = true; }
  }
  return [...owned];
}
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
