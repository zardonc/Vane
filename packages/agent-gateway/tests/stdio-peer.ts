import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';

const received: { id: number }[] = [];
const child = process.argv[2]?.startsWith('descendant') ? spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true }) : undefined;
createInterface({ input: process.stdin }).on('line', (line) => {
  if (process.argv[2] === 'descendant-timeout') { process.stdout.write(JSON.stringify({ method: 'probe/child', params: { childPid: child!.pid } }) + '\n'); return; }
  if (process.argv[2] === 'descendant-exit') { process.stdout.write(JSON.stringify({ method: 'probe/child', params: { childPid: child!.pid } }) + '\n'); setTimeout(() => process.exit(0), 50); return; }
  if (process.argv[2] === 'server-request') process.stdout.write(JSON.stringify({ id: 1, method: 'permission/request', params: {} }) + '\n');
  if (process.argv[2] === 'flood') process.stdout.write((JSON.stringify({ method: 'event', params: {} }) + '\n').repeat(4200));
  if (process.argv[2] === 'invalid') { process.stdout.write('[]\n'); return; }
  if (process.argv[2] === 'oversized') { process.stdout.write(JSON.stringify({ method: 'event', params: { text: 'x'.repeat(270000) } }) + '\n'); return; }
  if (process.argv[2] === 'malformed') { process.stdout.write('{\n'); return; }
  if (process.argv[2] === 'timeout') return;
  if (process.argv[2] === 'exit') { process.exit(0); }
  if (process.argv[2] === 'rpc-error') { process.stdout.write(JSON.stringify({ id: 1, error: { code: -32601, message: 'unknown method' } }) + '\n'); return; }
  received.push(JSON.parse(line) as { id: number });
  if (received.length !== 2) return;
  const output = received.toReversed().map((request) => JSON.stringify({
    jsonrpc: '2.0', id: request.id, result: process.argv[2] === 'sensitive' ? {
      text: 'Bearer secret-value C:/Users/private-user', apiKey: 'secret-value', model: 'private-model', tokenUsage: { totalTokens: 42 },
    } : process.argv[2] === 'containers' ? { threadId: 'private-user', rootTurnId: 'private-user',
      env: { 'C:/Users/private-user': 'secret-value' }, accessToken: 123456 }
      : { ordinal: request.id, ...(child ? { childPid: child.pid } : {}) },
  }) + '\r\n').join('');
  process.stdout.write(output.slice(0, 9));
  setTimeout(() => process.stdout.write(output.slice(9)), 10);
});
