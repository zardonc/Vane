import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// No credentials on argv or stdout. The host supplies its own scoped token.
const dataDir = process.env.VANE_DATA_DIR, token = process.env.VANE_SESSION_TOKEN;
if (!dataDir || !token) throw new Error('DAEMON_CONFIGURATION_REQUIRED');
const record = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8')) as { origin: string };
const origin = new URL(record.origin);
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.pathname !== '/'
  || origin.username || origin.password || origin.search || origin.hash) throw new Error('DAEMON_UNAVAILABLE');
async function forward(line: string): Promise<void> {
    let id: unknown = null;
    try {
      if (Buffer.byteLength(line) > 65536) throw new Error('MESSAGE_TOO_LARGE');
      const request = JSON.parse(line) as { id?: unknown }; id = request.id ?? null;
      const response = await fetch(`${origin.origin}/mcp`, { method: 'POST', body: line,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('DAEMON_UNAVAILABLE');
      if (response.status !== 202) {
        const reader = response.body?.getReader(); if (!reader) throw new Error('DAEMON_UNAVAILABLE');
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.length;
          if (size > 2097152) { await reader.cancel(); throw new Error('MESSAGE_TOO_LARGE'); } chunks.push(next.value); }
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!process.stdout.write(JSON.stringify(value) + '\n')) await new Promise<void>(resolve=>process.stdout.once('drain',resolve));
      }
    } catch { if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'DAEMON_UNAVAILABLE' } }) + '\n'); }
}
// Pull one chunk at a time: no unbounded request queue or partial-line buffer.
let pending = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  pending = Buffer.concat([pending, Buffer.from(chunk as Uint8Array)]);
  let end: number;
  while ((end = pending.indexOf(10)) >= 0) {
    if (end > 65536) throw new Error('MESSAGE_TOO_LARGE');
    const line = pending.subarray(0,end).toString('utf8'); pending = pending.subarray(end+1);
    if (line.trim()) await forward(line);
  }
  if (pending.length > 65536) throw new Error('MESSAGE_TOO_LARGE');
}
if (pending.length && pending.toString('utf8').trim()) await forward(pending.toString('utf8'));
