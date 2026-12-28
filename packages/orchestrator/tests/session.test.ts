import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ReplayDriver, type ExecutionIdentity, type NormalizedAgentEvent, type SessionHandle, type SessionRequest } from '../../agent-gateway/src/index.js';
import { RuntimeStore, RunnerRegistry, SessionManager } from '../src/index.js';

function fixture(driver = new ReplayDriver([{ type: 'text_delta', text: 'done' }])) {
  const dir = mkdtempSync(join(tmpdir(), 'vane-session-'));
  const store = new RuntimeStore(join(dir, 'workspace.db'));
  store.putProject({ id: 'p', name: 'Test', cwd: dir });
  for (const id of ['a', 'b']) store.putTask({ id, projectId: 'p', kind: 'general', cwd: dir });
  const registry = new RunnerRegistry(store);
  registry.create({ id: 'r', name: 'Replay', driverType: 'replay', maxConcurrency: 2, contextPolicy: { contextWindowTokens: 1000 } });
  const manager = new SessionManager(store, registry, () => driver);
  return { dir, store, registry, manager, driver, async cleanup() { await manager.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const identity = (id: string): ExecutionIdentity => ({ workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: id, runEpoch: 1, expectedTurnId: `turn-${id}`, requirementRevision: 1 });

test('cumulative cache metrics are snapshots, absent cache remains unknown, and stale feedback only audits', async () => {
  const usage = { totalTokens: 10000, inputTokens: 9900, outputTokens: 100, cachedInputTokens: 500, cacheWriteTokens: 25 };
  class DelayedReplay extends ReplayDriver {
    override async startTurn(session: SessionHandle, request: Parameters<ReplayDriver['startTurn']>[1]) {
      const turn = await super.startTurn(session, request);
      return { ...turn, events: (async function* () {
        yield { type: 'usage' as const, lifetime: { totalTokens: 999999, inputTokens: 999998, outputTokens: 1 }, currentContextTokens: 9999,
          sessionId: session.sessionId, sequence: 0, identity: { ...request.identity, ownerIncarnation: 'old' } };
        yield* turn.events;
      })() };
    }
  }
  const f = fixture(new DelayedReplay([{ type: 'usage', lifetime: usage }, { type: 'usage', lifetime: usage }]));
  try {
    const first = await execute(f, 'first');
    expect(f.store.getSession(first.session.id)).toMatchObject({ lifetimeUsage: usage, cacheMetrics: { readTokens: 500, writeTokens: 25, visibility: 'reported' } });
    expect(f.store.getSession(first.session.id)?.reportedTokens).toBeUndefined();
    expect(f.store.listDriverAudit('first')).toHaveLength(1);
    const next = await execute(f, 'next');
    expect(next.session.id).toBe(first.session.id);
  } finally { await f.cleanup(); }
  const unknown = fixture(new ReplayDriver([{ type: 'usage', lifetime: { totalTokens: 10, inputTokens: 9, outputTokens: 1 } }]));
  try {
    const first = await execute(unknown, 'first');
    expect(unknown.store.getSession(first.session.id)?.cacheMetrics).toEqual({ readTokens: null, writeTokens: null, visibility: 'unknown' });
  } finally { await unknown.cleanup(); }
});
class ObservedReplay extends ReplayDriver {
  readonly opened: SessionHandle[] = [];
  readonly closedHandles: SessionHandle[] = [];
  readonly resumed: SessionHandle[] = [];
  override async startSession(request: SessionRequest) { const handle = await super.startSession(request); this.opened.push(handle); return handle; }
  override async resumeSession(handle: SessionHandle, request: SessionRequest) { const resumed = await super.resumeSession(handle, request); this.resumed.push(resumed); return resumed; }
  override async closeSession(handle: SessionHandle) { await super.closeSession(handle); this.closedHandles.push(handle); }
}
async function execute(f: ReturnType<typeof fixture>, id: string, taskId = 'a', extra = {}) {
  const result = await f.manager.startRun({ taskId, runnerId: 'r', identity: identity(id), prompt: 'Continue', ...extra });
  if (result.status !== 'started') throw new Error(result.status);
  const events: NormalizedAgentEvent[] = [];
  for await (const event of result.turn.events) events.push(event);
  return { ...result, events, run: f.store.getRun(id)! };
}

test('different Tasks get isolated driver Sessions and an idle Task resumes its own Session', async () => {
  const f = fixture();
  try {
    const a = await execute(f, 'a1');
    const b = await execute(f, 'b1', 'b');
    const resumed = await execute(f, 'a2');
    expect(a.session.id).not.toBe(b.session.id);
    expect(resumed.session.id).toBe(a.session.id);
    expect(resumed.events[0]?.sessionId).toBe(a.events[0]?.sessionId);
    expect(resumed.events.at(-1)).toMatchObject({ type: 'turn_completed', status: 'completed' });
    expect(f.store.getSession(a.session.id)).toMatchObject({ status: 'idle', turnCount: 2 });
    expect(f.store.getSession(a.session.id)?.driverSessionId).toBe(a.events[0]?.sessionId);
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await f.cleanup(); }
});

test('a rejected real Replay resume creates a fresh Session with session_lost and the saved handoff', async () => {
  const driver = new ObservedReplay([]);
  const f = fixture(driver);
  try {
    const first = await execute(f, 'first', 'a', { handoffCard: 'Draft ready; verify next' });
    await driver.closeSession(driver.opened[0]!);
    const next = await execute(f, 'next');
    expect(next.run).toMatchObject({ rotationReason: 'session_lost', injectedHandoff: 'Draft ready; verify next' });
    expect(next.session.id).not.toBe(first.session.id);
    expect(f.store.getSession(first.session.id)?.status).toBe('closed');
    expect(driver.resumed).toHaveLength(0);
  } finally { await f.cleanup(); }
});

test('a broken Driver stream records failed, taints the Session, releases its slot, and closes its handle', async () => {
  const driver = new ObservedReplay([
    { type: 'usage', lifetime: { totalTokens: 10, inputTokens: 9, outputTokens: 1 } },
    { type: 'usage', lifetime: { totalTokens: 9, inputTokens: 8, outputTokens: 1 } },
  ]);
  const f = fixture(driver);
  try {
    await expect(execute(f, 'first')).rejects.toThrow('non_monotonic_usage');
    expect(f.store.getRun('first')).toMatchObject({ status: 'failed', holdsSlot: false });
    expect(f.store.listSessions('a')[0]?.status).toBe('tainted');
    expect(driver.closedHandles).toEqual(driver.opened);
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await f.cleanup(); }
});

test('unsupported Replay steering leaves context accounting unchanged and interruption remains usable', async () => {
  const f = fixture();
  try {
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work' });
    if (first.status !== 'started') throw new Error('unexpected queue');
    const before = f.store.getSession(first.session.id)!.estimatedTokens;
    expect(await f.manager.steerRun('first', identity('first'), '中'.repeat(1000))).toMatchObject({ status: 'rejected', reason: 'unsupported', requiresHandoff: true });
    expect(f.store.getSession(first.session.id)!.estimatedTokens).toBe(before);
    await f.manager.interruptRun('first', identity('first'));
    const events = [];
    for await (const event of first.turn.events) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'turn_completed', status: 'interrupted' });
  } finally { await f.cleanup(); }
});

test('two SQLite connections atomically reserve only one available Runner slot', async () => {
  const f = fixture(new ObservedReplay([]));
  const secondStore = new RuntimeStore(join(f.dir, 'workspace.db'));
  const secondManager = new SessionManager(secondStore, new RunnerRegistry(secondStore), () => new ObservedReplay([]));
  try {
    f.registry.update('r', { maxConcurrency: 1 });
    const results = await Promise.all([
      f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work' }),
      secondManager.startRun({ taskId: 'b', runnerId: 'r', identity: identity('second'), prompt: 'Work' }),
    ]);
    expect(results.map(result => result.status).sort()).toEqual(['queued', 'started']);
    expect(f.registry.slots('r').used).toBe(1);
    for (const result of results) if (result.status === 'started') for await (const _event of result.turn.events) void _event;
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await secondManager.close(); secondStore.close(); await f.cleanup(); }
});

test('released approval cannot run beyond capacity occupied by another Task', async () => {
  const f = fixture(new ObservedReplay([{ type: 'permission_requested', request: { requestId: 'approve', description: 'Approve' } }, { type: 'text_delta', text: 'must not execute' }]));
  try {
    f.registry.update('r', { maxConcurrency: 1, holdsSlotWhileWaitingHuman: false });
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work', onPermission: async () => 'allow' });
    if (first.status !== 'started') throw new Error('unexpected queue');
    const stream = first.turn.events[Symbol.asyncIterator]();
    await stream.next(); await stream.next();
    const second = await f.manager.startRun({ taskId: 'b', runnerId: 'r', identity: identity('second'), prompt: 'Work' });
    expect(second.status).toBe('started');
    await expect(stream.next()).rejects.toThrow('runner_full');
    expect(f.registry.slots('r').used).toBe(1);
    expect(f.store.getRun('first')).toMatchObject({ blockedReason: 'runner_full', holdsSlot: false });
    expect(f.store.listSessions('a')[0]?.status).toBe('tainted');
  } finally { await f.cleanup(); }
});

test('committing a Run with a bad foreign key rolls back its new Session too', async () => {
  const f = fixture();
  try {
    const first = await execute(f, 'first');
    expect(() => f.store.commitExecution({ ...first.run, id: 'bad-run', taskId: 'missing', sessionId: 'bad-session' },
      { ...first.session, id: 'bad-session' })).toThrow();
    expect(f.store.getRun('bad-run')).toBeUndefined();
    expect(f.store.getSession('bad-session')).toBeUndefined();
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await f.cleanup(); }
});

test('archived Session bindings and status cannot be rewritten into reusable history', async () => {
  const f = fixture();
  try {
    const first = await execute(f, 'first');
    const idle = f.store.getSession(first.session.id)!;
    expect(() => f.store.putRun({ ...first.run, taskId: 'b' })).toThrow('run_binding_immutable');
    expect(() => f.store.putSession({ ...idle, taskId: 'b' })).toThrow('session_binding_immutable');
    f.store.putSession({ ...idle, status: 'tainted' });
    expect(() => f.store.putSession({ ...idle, status: 'idle' })).toThrow('session_archived');
    expect((await execute(f, 'next')).run.rotationReason).toBe('session_tainted');
  } finally { await f.cleanup(); }
});

test('manager close cancels a partially consumed permission stream before the store closes', async () => {
  const f = fixture(new ObservedReplay([{ type: 'permission_requested', request: { requestId: 'approve', description: 'Approve' } }]));
  try {
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work', onPermission: () => new Promise(() => {}) });
    if (first.status !== 'started') throw new Error('unexpected queue');
    const stream = first.turn.events[Symbol.asyncIterator]();
    await stream.next(); await stream.next();
    await f.manager.close();
    expect((await stream.next()).done).toBe(true);
    expect(f.store.getSession(first.session.id)?.status).toBe('closed');
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await f.cleanup(); }
});

test('manual interruption reaches the actual Driver, taints the Session, and late approval cannot resurrect a Run', async () => {
  const driver = new ObservedReplay([{ type: 'permission_requested', request: { requestId: 'approve', description: 'Approve' } }, { type: 'text_delta', text: 'must not execute' }]);
  const f = fixture(driver);
  let resolveApproval!: (decision: 'allow') => void;
  const approval = new Promise<'allow'>(resolve => { resolveApproval = resolve; });
  try {
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work', onPermission: () => approval, handoffCard: 'Keep draft only' });
    if (first.status !== 'started') throw new Error('unexpected queue');
    const stream = first.turn.events[Symbol.asyncIterator]();
    await stream.next(); await stream.next();
    const pending = stream.next();
    await f.manager.interruptRun('first', identity('first'));
    expect((await pending).value).toMatchObject({ type: 'turn_completed', status: 'interrupted' });
    await stream.next();
    resolveApproval('allow');
    await approval; await Promise.resolve();
    expect(f.store.getRun('first')).toMatchObject({ status: 'interrupted', holdsSlot: false });
    expect(f.store.getSession(first.session.id)?.status).toBe('tainted');
    expect(f.registry.slots('r').used).toBe(0);
    expect((await execute(f, 'next', 'a', { onPermission: async () => 'allow' })).run.rotationReason).toBe('session_tainted');
  } finally { resolveApproval('allow'); await f.cleanup(); }
});

test.each([0, 700])('occupancy-only usage %s is preserved without inventing lifetime accounting', async contextTokens => {
  const f = fixture(new ObservedReplay([{ type: 'usage', contextTokens, contextWindowTokens: 1000 }]));
  try {
    const first = await execute(f, 'first');
    const next = await execute(f, 'next');
    expect(f.store.getSession(first.session.id)?.reportedTokens).toBe(contextTokens);
    if (contextTokens === 0) expect(next.session.id).toBe(first.session.id);
    else expect(next.run.rotationReason).toBe('context_limit');
  } finally { await f.cleanup(); }
});

test('lifetime accounting alone never becomes context occupancy', async () => {
  const f = fixture(new ObservedReplay([{ type: 'usage', lifetime: { totalTokens: 1000000, inputTokens: 999999, outputTokens: 1 } }]));
  try {
    const first = await execute(f, 'first');
    const next = await execute(f, 'next');
    expect(next.session.id).toBe(first.session.id);
    expect(f.store.getSession(first.session.id)?.reportedTokens).toBeUndefined();
  } finally { await f.cleanup(); }
});

test.each([
  { contextTokens: 50, hardTokenBudget: 50, contextWindowTokens: 1000 },
  { contextTokens: 70, hardTokenBudget: 100, contextWindowTokens: 100 },
])('guard takes the smaller hard budget and capacity ratio: %j', async usage => {
  const f = fixture(new ObservedReplay([{ type: 'usage', contextTokens: usage.contextTokens, contextWindowTokens: usage.contextWindowTokens }]));
  try {
    f.registry.update('r', { contextPolicy: { contextWindowTokens: 1000, hardTokenBudget: usage.hardTokenBudget } });
    await execute(f, 'first');
    expect((await execute(f, 'next')).run.rotationReason).toBe('context_limit');
  } finally { await f.cleanup(); }
});

test('last-call input remains accounting when exact occupancy is unavailable', async () => {
  const f = fixture(new ObservedReplay([{ type: 'usage', lastCall: { totalTokens: 705, inputTokens: 700, outputTokens: 5 } }]));
  try {
    const first = await execute(f, 'first');
    expect((await execute(f, 'next')).session.id).toBe(first.session.id);
  } finally { await f.cleanup(); }
});

test('closing the manager closes every handle and releases even unconsumed active Runs', async () => {
  const driver = new ObservedReplay([]);
  const f = fixture(driver);
  try {
    await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work' });
    await f.manager.startRun({ taskId: 'b', runnerId: 'r', identity: identity('second'), prompt: 'Work' });
    await f.manager.close();
    expect(driver.closedHandles).toEqual(driver.opened);
    expect(f.registry.slots('r').used).toBe(0);
    expect(f.store.listRuns().map(run => run.status)).toEqual(['interrupted', 'interrupted']);
    expect(f.store.listSessions().map(session => session.status)).toEqual(['closed', 'closed']);
  } finally { await f.cleanup(); }
});

test('explicit restart recovery releases abandoned reservations and preserves deterministic handoff', async () => {
  const f = fixture(new ObservedReplay([]));
  const receiver = new ObservedReplay([]);
  let reopened: RuntimeStore | undefined;
  let manager: SessionManager | undefined;
  try {
    f.registry.update('r', { maxConcurrency: 1 });
    const abandoned = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('abandoned'), prompt: 'Work', handoffCard: 'Goal: finish; Open: incomplete; Next: check files' });
    if (abandoned.status !== 'started') throw new Error('unexpected queue');
    f.store.close();
    reopened = new RuntimeStore(join(f.dir, 'workspace.db'));
    manager = new SessionManager(reopened, new RunnerRegistry(reopened), () => receiver);
    expect(await manager.recoverAfterRestart()).toBe(1);
    expect(reopened.getRun('abandoned')).toMatchObject({ status: 'failed', holdsSlot: false, handoffCard: 'Goal: finish; Open: incomplete; Next: check files' });
    const next = await manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('next'), prompt: 'Continue' });
    expect(next).toMatchObject({ status: 'started', run: { rotationReason: 'session_lost', injectedHandoff: 'Goal: finish; Open: incomplete; Next: check files' } });
    if (next.status === 'started') for await (const _event of next.turn.events) void _event;
    expect(reopened.getSession(abandoned.session.id)?.status).toBe('closed');
    expect(await manager.recoverAfterRestart()).toBe(0);
  } finally {
    if (manager) await manager.close();
    reopened?.close();
    for (const handle of (f.driver as ObservedReplay).opened) await f.driver.closeSession(handle);
    f.store.close(); rmSync(f.dir, { recursive: true, force: true });
  }
});

test.each(['manual_reset', 'runner_switched'] as const)('%s closes the old Session and hands off to a fresh one', async reason => {
  const driver = new ObservedReplay([]);
  const f = fixture(driver);
  try {
    const first = await execute(f, 'first', 'a', { handoffCard: 'Keep draft; verify next' });
    if (reason === 'runner_switched') f.registry.update('r', { defaultModel: 'another-model' });
    const next = await execute(f, 'next', 'a', { resetSession: reason === 'manual_reset' });
    expect(next.run).toMatchObject({ rotationReason: reason, injectedHandoff: 'Keep draft; verify next' });
    expect(next.session.id).not.toBe(first.session.id);
    expect(f.store.getSession(first.session.id)?.status).toBe('closed');
    expect(driver.closedHandles).toHaveLength(1);
  } finally { await f.cleanup(); }
});

test('SQLite reopen preserves history and handoff but never fabricates a missing driver handle', async () => {
  const f = fixture(new ObservedReplay([]));
  let reopened: RuntimeStore | undefined;
  let nextManager: SessionManager | undefined;
  try {
    const first = await execute(f, 'first', 'a', { handoffCard: 'Goal: finish; Done: draft; Next: verify' });
    f.store.close();
    reopened = new RuntimeStore(join(f.dir, 'workspace.db'));
    const receiver = new ObservedReplay(request => [{ type: 'text_delta', text: request.handoff ?? 'missing' }]);
    nextManager = new SessionManager(reopened, new RunnerRegistry(reopened), () => receiver);
    const next = await nextManager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('next'), prompt: 'Continue' });
    if (next.status !== 'started') throw new Error('unexpected queue');
    const events = [];
    for await (const event of next.turn.events) events.push(event);
    expect(reopened.getRun('first')?.handoffCard).toBe('Goal: finish; Done: draft; Next: verify');
    expect(reopened.getRun('next')?.rotationReason).toBe('session_lost');
    expect(reopened.getSession(first.session.id)?.status).toBe('closed');
    expect(receiver.resumed).toHaveLength(0);
    expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'Goal: finish; Done: draft; Next: verify' }));
  } finally {
    if (nextManager) await nextManager.close();
    reopened?.close();
    // The old Replay object simulates the dead process; release its controlled handles separately.
    for (const handle of (f.driver as ObservedReplay).opened) await f.driver.closeSession(handle);
    f.store.close(); rmSync(f.dir, { recursive: true, force: true });
  }
});

test('atomic Runner slots queue excess Runs and pending_review_changes releases capacity', async () => {
  const f = fixture(new ObservedReplay([]));
  try {
    f.registry.update('r', { maxConcurrency: 1 });
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work', completionStatus: 'pending_review_changes' });
    const queued = await f.manager.startRun({ taskId: 'b', runnerId: 'r', identity: identity('second'), prompt: 'Work' });
    expect(queued).toMatchObject({ status: 'queued', blockedReason: 'runner_full', run: { status: 'queued', holdsSlot: false } });
    expect(f.registry.slots('r')).toEqual({ used: 1, max: 1, available: 0 });
    if (first.status !== 'started') throw new Error('unexpected queue');
    for await (const _event of first.turn.events) void _event;
    expect(f.store.getRun('first')).toMatchObject({ status: 'pending_review_changes', holdsSlot: false });
    expect((await execute(f, 'second', 'b')).run.status).toBe('completed');
  } finally { await f.cleanup(); }
});

test.each([true, false])('waiting_human holds a Runner slot according to policy %s', async holds => {
  const f = fixture(new ObservedReplay([{ type: 'permission_requested', request: { requestId: 'permission', description: 'Approve' } }]));
  try {
    f.registry.update('r', { maxConcurrency: 1, holdsSlotWhileWaitingHuman: holds });
    const first = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Work', onPermission: async () => 'allow' });
    if (first.status !== 'started') throw new Error('unexpected queue');
    const events = first.turn.events[Symbol.asyncIterator]();
    await events.next();
    expect((await events.next()).value).toMatchObject({ type: 'permission_requested' });
    expect(f.store.getRun('first')?.status).toBe('waiting_human');
    expect(f.registry.slots('r').used).toBe(holds ? 1 : 0);
    expect((await events.next()).value).toMatchObject({ type: 'permission_resolved', decision: 'allow' });
    expect(f.store.getRun('first')?.status).toBe('running');
    expect(f.registry.slots('r').used).toBe(1);
    for (;;) { if ((await events.next()).done) break; }
    expect(f.registry.slots('r').used).toBe(0);
  } finally { await f.cleanup(); }
});

test('abandoning a Turn taints and closes it; the next Run never resumes it', async () => {
  const driver = new ObservedReplay([{ type: 'text_delta', text: 'unfinished' }]);
  const f = fixture(driver);
  try {
    const started = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('first'), prompt: 'Start', handoffCard: 'Keep draft only' });
    if (started.status !== 'started') throw new Error('unexpected queue');
    for await (const _event of started.turn.events) { void _event; break; }
    expect(f.store.getSession(started.session.id)?.status).toBe('tainted');
    const next = await execute(f, 'next');
    expect(next.run.rotationReason).toBe('session_tainted');
    expect(next.session.id).not.toBe(started.session.id);
    expect(driver.resumed).toHaveLength(0);
    expect(driver.closedHandles).toHaveLength(1);
  } finally { await f.cleanup(); }
});

test('Librarian creates and closes a fresh driver Session for every Run', async () => {
  const driver = new ObservedReplay([]);
  const f = fixture(driver);
  try {
    f.store.putTask({ id: 'a', projectId: 'p', kind: 'kb_maintenance', cwd: f.dir });
    const first = await execute(f, 'first');
    const next = await execute(f, 'next');
    expect(next.session.id).not.toBe(first.session.id);
    expect(driver.resumed).toHaveLength(0);
    expect(driver.closedHandles).toEqual(driver.opened);
    expect(f.store.listSessions('a').map(session => session.status)).toEqual(['closed', 'closed']);
  } finally { await f.cleanup(); }
});

test('reliable zero occupancy preserves the Session past the fallback turn cap', async () => {
  const driver = new ObservedReplay([{ type: 'usage', lifetime: { totalTokens: 1000000, inputTokens: 999999, outputTokens: 1 }, contextTokens: 0 }]);
  const f = fixture(driver);
  try {
    const first = await execute(f, 'run-1');
    for (let i = 2; i <= 20; i++) expect((await execute(f, `run-${i}`)).session.id).toBe(first.session.id);
    const next = await execute(f, 'run-21');
    expect(next.run.rotationReason).toBeUndefined();
    expect(next.session.id).toBe(first.session.id);
    expect(f.store.getSession(first.session.id)).toMatchObject({ status: 'idle', turnCount: 21 });
  } finally { await f.cleanup(); }
});

test('unknown occupancy rotates at the configured fallback turn cap', async () => {
  const f = fixture(new ReplayDriver([{ type: 'text_delta', text: 'long'.repeat(1000) }]));
  try {
    f.registry.update('r', { contextPolicy: { contextWindowTokens: 1000, maxSessionTurns: 2 } });
    const first = await execute(f, 'first');
    expect((await execute(f, 'second')).session.id).toBe(first.session.id);
    const third = await execute(f, 'third');
    expect(third.session.id).not.toBe(first.session.id);
    expect(third.run.rotationReason).toBe('context_limit');
  } finally { await f.cleanup(); }
});

test('a later missing cache snapshot becomes unknown instead of retaining measured cache values', async () => {
  const f = fixture(new ReplayDriver(request => [{ type: 'usage', lifetime: request.identity.runId === 'first'
    ? { totalTokens: 100, inputTokens: 90, outputTokens: 10, cachedInputTokens: 50, cacheWriteTokens: 25 }
    : { totalTokens: 200, inputTokens: 180, outputTokens: 20 } }]));
  try {
    const first = await execute(f, 'first');
    expect(f.store.getSession(first.session.id)?.cacheMetrics).toMatchObject({ readTokens: 50, writeTokens: 25 });
    await execute(f, 'next');
    expect(f.store.getSession(first.session.id)?.cacheMetrics).toEqual({ readTokens: null, writeTokens: null, visibility: 'unknown' });
  } finally { await f.cleanup(); }
});

test.each(['compaction', 'truncation'] as const)('%s is accounting evidence and preserves a Session at zero occupancy', async reason => {
  const driver = new ObservedReplay([
    { type: 'usage', lifetime: { totalTokens: 50000, inputTokens: 49900, outputTokens: 100 }, contextTokens: 0 },
    { type: 'provider_compaction', reason },
  ]);
  const f = fixture(driver);
  try {
    const first = await execute(f, 'first', 'a', { handoffCard: 'Keep draft; review next' });
    const next = await execute(f, 'next');
    expect(next.run.rotationReason).toBeUndefined();
    expect(next.session.id).toBe(first.session.id);
    expect(f.store.getSession(first.session.id)).toMatchObject({ status: 'idle', reportedTokens: 0, compactionDetected: true });
    expect(driver.closedHandles).toHaveLength(0);
  } finally { await f.cleanup(); }
});

test.each([['Chinese', '中'.repeat(46)], ['ASCII', 'x'.repeat(272)]])('%s estimates do not rotate without native occupancy', async (_label, text) => {
  const driver = new ObservedReplay([{ type: 'text_delta', text }]);
  const f = fixture(driver);
  try {
    f.registry.update('r', { contextPolicy: { contextWindowTokens: 100 } });
    const first = await execute(f, 'first', 'a', { handoffCard: 'Draft ready' });
    const next = await execute(f, 'next');
    expect(next.run.rotationReason).toBeUndefined();
    expect(next.session.id).toBe(first.session.id);
    expect(f.store.getSession(first.session.id)?.reportedTokens).toBeUndefined();
    expect(driver.closedHandles).toHaveLength(0);
  } finally { await f.cleanup(); }
});

test('native context ratio rotates and closes the old handle, injecting the saved deterministic handoff', async () => {
  const driver = new ObservedReplay((request) => request.identity.runId === 'first'
    ? [{ type: 'usage', lifetime: { totalTokens: 9000, inputTokens: 8800, outputTokens: 200 }, contextTokens: 700 }]
    : [{ type: 'text_delta', text: `handoff=${request.handoff}` }]);
  const f = fixture(driver);
  try {
    const first = await execute(f, 'first', 'a', { handoffCard: 'Goal: finish; Done: draft; Files: a.md; Open: review; Next: verify' });
    const next = await execute(f, 'next');
    expect(next.run).toMatchObject({ rotationReason: 'context_limit', injectedHandoff: 'Goal: finish; Done: draft; Files: a.md; Open: review; Next: verify' });
    expect(next.session.id).not.toBe(first.session.id);
    expect(f.store.getSession(first.session.id)?.status).toBe('rotated');
    expect(driver.closedHandles).toEqual([driver.opened[0]]);
    const retry = await f.manager.startRun({ taskId: 'a', runnerId: 'r', identity: identity('next'), prompt: 'Retry same rotation' });
    expect(retry).toMatchObject({ status: 'existing', run: { id: 'next', sessionId: next.session.id } });
    expect(driver.opened).toHaveLength(2);
    expect(next.events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'handoff=Goal: finish; Done: draft; Files: a.md; Open: review; Next: verify' }));
  } finally { await f.cleanup(); }
});
