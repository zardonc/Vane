import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startDaemon } from '../apps/daemon/src/server.js';

// Owned fixture policy matches #32's public scenario. It grants no arbitrary
// HTTP caller authority and is never used as a real-platform admission receipt.
const root = process.env.VANE_MEASUREMENT_FIXTURE_ROOT;
if (!root || !resolve(root).startsWith(resolve('target/issue-33/runs') + '\\') && !resolve(root).startsWith(resolve('target/issue-33/runs') + '/')) throw new Error('OWNED_FIXTURE_REQUIRED');
const nativeBinary = resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp');
const hash = createHash('sha256').update(readFileSync(nativeBinary)).digest('hex'), provider = resolve(root, 'provider.cjs');
const approval = (command: string, args: readonly string[]) => ({ platform: process.platform, implementationVersion: hash, nativeBinarySha256: hash,
  evidenceId: 'P1R-16-owned-fixture-mechanism', controlledStart: true as const, ownership: true as const, physicalStop: true as const, approvalId: 'owned-fixture-only', command, args });
const daemon = await startDaemon({ dataDir: resolve(root, 'data'), nativeBinary, nativeImplementationVersion: hash, workspaceRoots: [resolve(root, '.vane-wt')],
  authorizeCodeWrite: async (_task, _copy, runner) => runner.command[0] === process.execPath && runner.command[1] === provider ? approval(runner.command[0], runner.command.slice(1)) : undefined,
  authorizeDeliveryVerification: async request => request.command === process.execPath ? approval(request.command, request.args) : undefined });
process.stdout.write(JSON.stringify({ type: 'ready', origin: daemon.origin }) + '\n');
process.once('SIGTERM', () => { void daemon.close(); }); process.once('SIGINT', () => { void daemon.close(); });
await daemon.closed;
