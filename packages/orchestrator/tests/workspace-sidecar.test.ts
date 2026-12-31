import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ExecutionIdentity } from '@vane/agent-gateway';
import type { RuntimeStore } from '../src/store/runtime-store.js';
import type { ResourceCoordinator } from '../src/resources/coordinator.js';
import { WorkspaceService } from '../src/workspace/service.js';
import { DeliveryService } from '../src/workspace/delivery.js';
import type { WorkspaceRecord } from '../src/workspace/types.js';
import type { DeliveryOptions } from '../src/workspace/delivery-types.js';

function fixture(bytes: string, physicalStop = true) {
  const root = mkdtempSync(join(tmpdir(), 'vane-sidecar-')), cwd = join(root, 'workspace'), original = join(root, 'original');
  for (const path of [cwd, original, join(root, '.meta', 'workspaces')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(cwd, 'foreign'), 'never delete'); writeFileSync(join(original, 'code'), 'base\r\n');
  const sidecar = join(root, '.meta', 'workspaces', 'w.json'); writeFileSync(sidecar, bytes);
  const identity: ExecutionIdentity = { workspaceId: 'w', ownerIncarnation: 'owner', runId: 'run', runEpoch: 1, expectedTurnId: 'turn', requirementRevision: 1 };
  const record: WorkspaceRecord = { id: 'w', taskId: 't', mode: 'worktree', ownership: 'managed', sourceCwd: root, cwd, controlRoot: root,
    rootIdentity: 'root', repoKey: 'repo', commonDir: root, baseHeadSha: 'base', baselineSha: 'base', expectedHeadSha: 'base', lastOpId: 'op', phase: 'ready',
    ownerEpoch: 1, ownerIncarnation: 'owner', reservationPath: join(root, 'reservation'), setupStatus: 'not_required',
    payload: { selectedCommit: 'base', execution: { phase: 'idle', identity, protectedDigest: 'digest' } } };
  const store = { getWorkspace: () => record } as unknown as RuntimeStore;
  const workspaces = new WorkspaceService(store, { locks: { acquire: vi.fn(() => { throw new Error('UNEXPECTED_LOCK'); }) } });
  // Replace only the OS proof seam; recycle -> refreshStopped -> assertStopped -> sidecar reconciliation are production code.
  const proof = vi.spyOn(workspaces as unknown as { proveStopped(record: WorkspaceRecord, owner: ExecutionIdentity): Promise<void> }, 'proveStopped')
    .mockImplementation(async () => { if (!physicalStop) throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED'); });
  const resources = { acquire: vi.fn(() => { throw new Error('UNEXPECTED_RESOURCE'); }) } as unknown as ResourceCoordinator;
  const delivery = new DeliveryService(store, workspaces, resources, { runtime: {} } as DeliveryOptions);
  return { root, cwd, original, sidecar, identity, proof, delivery, record, workspaces, close() { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); } };
}

for (const bytes of ['{}', 'null', '[]', '{"payload":null}', '{"payload":[]}', '{']) {
  test(`malformed sidecar ${bytes} maps to SIDECAR_CHANGED through recycle and preserves both directories`, async () => {
    const f = fixture(bytes); try {
      await expect(f.delivery.recycle({ workspaceId: 'w', identity: f.identity, manifestSha256: 'digest', authorization: 'recycle_verified_workspace' })).rejects.toThrow('SIDECAR_CHANGED');
      expect(f.proof).toHaveBeenCalledOnce(); expect(readFileSync(f.sidecar, 'utf8')).toBe(bytes);
      expect(existsSync(f.cwd)).toBe(true); expect(existsSync(f.original)).toBe(true);
      expect(readFileSync(join(f.cwd, 'foreign'), 'utf8')).toBe('never delete'); expect(readFileSync(join(f.original, 'code'), 'utf8')).toBe('base\r\n');
    } finally { f.close(); }
  });
}

test('unknown physical stop refuses recycle before malformed sidecar handling, without rewriting evidence', async () => {
  const f = fixture('{}', false); try {
    await expect(f.delivery.recycle({ workspaceId: 'w', identity: f.identity, manifestSha256: 'digest', authorization: 'recycle_verified_workspace' })).rejects.toThrow('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    expect(readFileSync(f.sidecar, 'utf8')).toBe('{}'); expect(existsSync(f.cwd)).toBe(true); expect(existsSync(f.original)).toBe(true);
  } finally { f.close(); }
});
