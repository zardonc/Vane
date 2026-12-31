import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { accountTrees, type ProcessObservation, type ProcessIdentity } from '../apps/daemon/src/measurement-records.js';

/** Fresh bounded queries only; this observer never admits, stops or cleans a process. */
export async function sampleOwnedTrees(appRoots: ProcessIdentity[], agentRoots: ProcessIdentity[]) {
  const start = performance.now();
  if (process.platform !== 'win32') return { valid: false, rows: [], durationMs: performance.now() - start, reasons: ['macOS sampler not runtime verified; Windows private commit semantics do not apply'], desktop: 'absent', lifetimeCoverage: 'unknown' };
  try {
    const roots = [...new Set([...appRoots, ...agentRoots].map(root => root.pid))];
    const raw = await new Promise<string>((done, reject) => execFile('pwsh', ['-NoProfile', '-NonInteractive', '-File', resolve('scripts/measure-owned-processes.ps1'), '-RootPids', roots.join(',')],
      { timeout: 2500, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : done(stdout)));
    const result = JSON.parse(raw) as { rows: ProcessObservation[]; complete: boolean; semantics: string; missing: number[] };
    return { ...accountTrees(result.rows, appRoots, agentRoots, result.complete), rows: result.rows, durationMs: performance.now() - start, semantics: result.semantics,
      missing: result.missing, desktop: 'absent', lifetimeCoverage: 'unknown: between snapshots short-lived CLI/proxy/descendants may be unobserved' };
  } catch { return { valid: false, rows: [], durationMs: performance.now() - start, reasons: ['bounded inventory failed/permission denied/timeout; metrics unknown'], desktop: 'absent', lifetimeCoverage: 'unknown' }; }
}

export async function discoverBirth(pid: number): Promise<ProcessIdentity> {
  // The initial discovery cannot establish accounting; subsequent samples bind this birth.
  if (process.platform !== 'win32') return { pid, birth: 'unverified-platform' };
  const raw = await new Promise<string>((done, reject) => execFile('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | ForEach-Object { $_.CreationDate.ToUniversalTime().ToString('o') }`],
    { timeout: 2500, windowsHide: true, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : done(stdout.trim())));
  if (!raw) throw new Error('PROCESS_BIRTH_UNOBSERVED');
  return { pid, birth: raw };
}
