import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { ReplayDriver, type ExecutionIdentity } from '@vane/agent-gateway';
import { RuntimeStore, RunnerRegistry, SessionManager, type StartRunRequest } from '../index.js';

const tempRoot = realpathSync(tmpdir());
const directory = mkdtempSync(join(tempRoot, 'vane-session-demo-'));
function removeDemoDirectory(): void {
  if (dirname(directory) !== tempRoot || !basename(directory).startsWith('vane-session-demo-')) throw new Error('unexpected_demo_directory');
  rmSync(directory, { recursive: true, force: true });
}
const store = new RuntimeStore(join(directory, 'runtime', 'workspace.db'));
const registry = new RunnerRegistry(store);
const driver = new ReplayDriver(request => request.identity.runId === 'ratio-source'
  ? [{ type: 'usage', contextTokens: 700, contextWindowTokens: 1000 }]
  : [{ type: 'text_delta', text: request.handoff ? `Received: ${request.handoff}` : 'Controlled work complete' }]);
const manager = new SessionManager(store, registry, () => driver);
const identity = (id: string): ExecutionIdentity => ({ workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: id, runEpoch: 1, expectedTurnId: `turn-${id}`, requirementRevision: 1 });
async function execute(id: string, taskId: string, extra: Partial<StartRunRequest> = {}) {
  const result = await manager.startRun({ taskId, runnerId: 'replay', identity: identity(id), prompt: 'Continue', ...extra });
  if (result.status !== 'started') throw new Error(result.status);
  const output: string[] = [];
  for await (const event of result.turn.events) if (event.type === 'text_delta') output.push(event.text);
  return { ...result, run: store.getRun(id)!, output };
}
try {
  store.putProject({ id: 'demo', name: 'Temporary Replay demo', cwd: directory });
  for (const id of ['task-a', 'task-b', 'librarian']) store.putTask({ id, projectId: 'demo', kind: id === 'librarian' ? 'kb_maintenance' : 'general', cwd: directory });
  registry.create({ id: 'replay', name: 'Offline Replay', driverType: 'replay', maxConcurrency: 2, contextPolicy: { contextWindowTokens: 1000 } });
  const first = await execute('a1', 'task-a');
  const isolated = await execute('b1', 'task-b');
  const reused = await execute('a2', 'task-a');
  const librarian1 = await execute('l1', 'librarian');
  const librarian2 = await execute('l2', 'librarian');
  const handoffCard = 'Goal: finish demo; Done: draft; Files: none; Open: review; Next: verify';
  const ratio = await execute('ratio-source', 'task-a', { handoffCard });
  const rotated = await execute('ratio-next', 'task-a');
  registry.update('replay', { maxConcurrency: 1 });
  const occupying = await manager.startRun({ taskId: 'task-a', runnerId: 'replay', identity: identity('occupying'), prompt: 'Work', completionStatus: 'pending_review_changes' });
  const queued = await manager.startRun({ taskId: 'task-b', runnerId: 'replay', identity: identity('queued'), prompt: 'Continue' });
  if (occupying.status !== 'started' || queued.status !== 'queued') throw new Error('demo_slot_expectation_failed');
  for await (const _event of occupying.turn.events) void _event;
  const releasedSlots = registry.slots('replay').used;
  await execute('queued', 'task-b');
  await manager.close();
  const result = {
    mode: 'offline-temporary-sqlite',
    isolatedTasks: first.session.id !== isolated.session.id,
    reusedIdle: first.session.id === reused.session.id,
    librarianFresh: librarian1.session.id !== librarian2.session.id,
    ratioRotation: rotated.run.rotationReason,
    oldSession: store.getSession(ratio.session.id)?.status,
    handoffDelivered: rotated.output.includes(`Received: ${handoffCard}`),
    queuedReason: queued.blockedReason,
    pendingReviewReleasedSlot: releasedSlots === 0,
    finalSlots: registry.slots('replay').used,
    allHandlesClosed: store.listSessions().every(session => session.status === 'closed' || session.status === 'rotated'),
  };
  if (!result.isolatedTasks || !result.reusedIdle || !result.librarianFresh || result.ratioRotation !== 'context_limit'
    || !result.handoffDelivered || !result.pendingReviewReleasedSlot || result.finalSlots !== 0 || !result.allHandlesClosed) throw new Error('demo_assertion_failed');
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  try { await manager.close(); } finally {
    store.close();
    removeDemoDirectory();
  }
}
