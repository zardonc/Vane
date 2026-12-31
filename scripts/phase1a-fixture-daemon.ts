import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DeliveryService, type ApproveRequest } from '../packages/orchestrator/dist/index.js';
import { startDaemon } from '../apps/daemon/src/server.js';

// Owned fixture policy matches #32's public scenario. It grants no arbitrary
// HTTP caller authority and is never used as a real-platform admission receipt.
const root = process.env.VANE_MEASUREMENT_FIXTURE_ROOT;
if (!root || !resolve(root).startsWith(resolve('target/issue-33/runs') + '\\') && !resolve(root).startsWith(resolve('target/issue-33/runs') + '/')) throw new Error('OWNED_FIXTURE_REQUIRED');
const diagnostics = process.env.VANE_TEST_CLEANUP_EVIDENCE_DIR;
if (diagnostics) {
  const approve = DeliveryService.prototype.approve;
  // This owned fixture alone retains safe internal codes before HTTP's generic fallback.
  DeliveryService.prototype.approve = async function (this: DeliveryService, request: ApproveRequest) {
    const started = performance.now();
    try { return await approve.call(this, request); }
    catch (error) {
      const code = error instanceof Error && /^(?:[A-Z_]{1,64}|(?:cleanup|runtime|process|native|permission|git|artifact|candidate|workspace|delivery)_[a-z_]{1,48})$/.test(error.message) ? error.message : 'unclassified_error';
      const systemCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      try {
        mkdirSync(diagnostics, { recursive: true });
        writeFileSync(join(diagnostics, `h4b-approval-${process.pid}-${Date.now()}.json`), JSON.stringify({ label: 'h4b-approval', elapsedMs: performance.now() - started, code,
          cause: { phase: 'delivery_approve', ...(typeof systemCode === 'string' && /^(ENOENT|EEXIST|EPERM|EACCES|EIO|ENOTDIR|ENOSPC|ENOTEMPTY|ETIMEDOUT|EBADF|EBUSY|EINVAL|ELOOP)$/.test(systemCode) ? { systemCode } : {}) } }, null, 2), { mode: 0o600 });
      } catch { /* Evidence I/O never replaces the operation error. */ }
      throw error;
    }
  };
}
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
