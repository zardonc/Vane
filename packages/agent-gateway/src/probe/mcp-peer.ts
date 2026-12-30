import { createInterface } from 'node:readline';

/** Controlled protocol peer, never an installed agent recording. No IO tools. */
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line) as { id?: string | number; method: string; params?: { protocolVersion?: string } };
  if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {
    protocolVersion: request.params?.protocolVersion ?? '2025-11-25',
    capabilities: { tools: {} }, serverInfo: { name: 'vane_probe', version: '0.1.0' },
  } : request.method === 'tools/list' ? { tools: [{ name: 'vane_probe_ping', description: 'Controlled read-only probe marker.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } : request.method === 'ping' ? {} : undefined;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(result ? { result } : {
    error: { code: -32601, message: 'Controlled peer supports discovery only.' },
  }) }) + '\n');
});
