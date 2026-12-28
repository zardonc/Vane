import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startDaemon } from './server.js';
const dataDir = process.env.VANE_DATA_DIR;
const nativeBinary = process.env.VANE_NATIVE_BINARY;
if (!dataDir || !nativeBinary) throw new Error('DAEMON_CONFIGURATION_REQUIRED');
function failure(error:unknown):void {
  process.stderr.write(JSON.stringify({error:error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'DAEMON_UNAVAILABLE'})+'\n');
  process.exitCode=1;
}
try {
  const daemon = await startDaemon({ dataDir, nativeBinary, automatic: process.argv.includes('--automatic'),
    ...(process.env.VANE_IDLE_MS ? {idleMs:Number(process.env.VANE_IDLE_MS)} : {}),
    ...(process.env.VANE_UI_DIST ? { staticDirectory: resolve(process.env.VANE_UI_DIST) } : {}) });
  process.stdout.write(JSON.stringify({ type: 'ready', origin: daemon.origin }) + '\n');
  process.once('SIGTERM', () => { void daemon.close(); }); process.once('SIGINT', () => { void daemon.close(); });
  await daemon.closed;
} catch (error) {
  // A concurrent cold starter attaches to the already locked writer; it never opens SQLite.
  const path = join(dataDir, 'daemon.json');
  if (error instanceof Error && error.message === 'DAEMON_BUSY' && existsSync(path)) {
    try {
    const record = JSON.parse(readFileSync(path, 'utf8')) as { origin: string; managementToken: string };
    const address = new URL(record.origin);
    if (address.hostname !== '127.0.0.1' || address.protocol !== 'http:' || address.username || address.password
      || address.pathname !== '/' || address.search || address.hash || typeof record.managementToken!=='string'
      || !/^[A-Za-z0-9_-]{43}$/.test(record.managementToken)) throw new Error('DAEMON_UNAVAILABLE', {cause:error});
    const response = await fetch(`${record.origin}/api/status`, { headers: { Authorization: `Bearer ${record.managementToken}` }, signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error('DAEMON_UNAVAILABLE', { cause: error });
    process.stdout.write(JSON.stringify({ type: 'attached', origin: record.origin }) + '\n');
    } catch { failure(new Error('DAEMON_UNAVAILABLE')); }
  } else failure(error);
}
