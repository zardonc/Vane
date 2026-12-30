import { RpcPeer } from './rpc.js';
import { sanitize } from './recording.js';
import { liveProbe } from './live.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === '--live' && !args.includes('--opt-in')) throw new Error('opt_in_required');
  const separator = args.indexOf('--');
  const command = args[separator + 1];
  if (args[0] === '--live' && separator > 0 && command) {
    const ok = await liveProbe({ driver: args[1] ?? '', command, args: args.slice(separator + 2),
      handshakeOnly: args.includes('--handshake-only'), mcpOnly: args.includes('--mcp-only') });
    if (!ok) process.exitCode = 1;
    return;
  }
  if (args[0] !== '--controlled' || separator < 0 || !command) throw new Error('invalid_arguments');
  const peer = new RpcPeer(command, args.slice(separator + 2));
  let result: unknown;
  try {
    const responses = args[1] === 'mcp' ? [await peer.request('initialize', { protocolVersion: '2025-11-25',
      capabilities: {}, clientInfo: { name: 'vane_probe', version: '0.1.0' } }), await peer.request('tools/list', {})]
      : await Promise.all([peer.request('probe/first', {}), peer.request('probe/second', {})]);
    result = { ok: true, responses };
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : 'probe_failed', recording: peer.messages };
    process.exitCode = 1;
  } finally { await peer.close(); }
  console.log(JSON.stringify(sanitize(result)));
}

main().catch((error: unknown) => {
  const code = error instanceof Error && /^(invalid_arguments|opt_in_required)$/.test(error.message) ? error.message : 'probe_failed';
  console.log(JSON.stringify({ ok: false, error: code }));
  process.exitCode = 1;
});
