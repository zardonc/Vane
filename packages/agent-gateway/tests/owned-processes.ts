import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
export async function ownedTree(root: number): Promise<number[]> {
  if (process.platform !== 'win32') return [root];
  const { stdout, stderr } = await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{Name="CreationTicks";Expression={$_.CreationDate.ToUniversalTime().Ticks.ToString()}})'], { windowsHide: true, timeout: 5000 });
  const processes = JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number; CreationTicks: string }[];
  if (stderr.trim() || !Array.isArray(processes) || processes.some(item => !Number.isSafeInteger(item.ProcessId)
    || !Number.isSafeInteger(item.ParentProcessId) || !/^[1-9]\d*$/.test(item.CreationTicks))) throw new Error('owned_tree_inspection_failed');
  const births = new Map(processes.map(item => [item.ProcessId, BigInt(item.CreationTicks)]));
  if (!births.has(root)) throw new Error('owned_tree_inspection_failed');
  const owned = new Set([root]);
  for (let changed = true; changed;) {
    changed = false;
    for (const item of processes) if (owned.has(item.ParentProcessId) && !owned.has(item.ProcessId)
      && births.get(item.ProcessId)! >= births.get(item.ParentProcessId)!) { owned.add(item.ProcessId); changed = true; }
  }
  return [...owned];
}
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
