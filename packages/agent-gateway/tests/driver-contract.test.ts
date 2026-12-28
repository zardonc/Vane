import { expect, test } from 'vitest';
import { ReplayDriver, type AgentDriver, type ExecutionIdentity } from '../src/index.js';

const identity: ExecutionIdentity = { workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: 'run-1', runEpoch: 1, expectedTurnId: 'turn-1', requirementRevision: 1 };

test('replay dispatch streams deterministic output bound to an immutable execution identity', async () => {
  const driver: AgentDriver = new ReplayDriver([{ type: 'text_delta', text: 'Hello' }]);
  const session = await driver.startSession({ taskId: 'task-1', runnerId: 'runner-1', cwd: '.' });
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  const events = [];
  for await (const event of turn.events) events.push(event);
  expect(events).toMatchObject([
    { type: 'turn_started', identity, sessionId: session.sessionId },
    { type: 'text_delta', text: 'Hello', identity },
    { type: 'turn_completed', status: 'completed', identity },
  ]);
  expect(Object.isFrozen(turn.identity)).toBe(true);
});

test('permission callback suspends replay until approval and resumes once', async () => {
  let approve!: (decision: 'allow') => void;
  const decision = new Promise<'allow'>((resolve) => { approve = resolve; });
  const driver = new ReplayDriver([
    { type: 'permission_requested', request: { requestId: 'permission-1', description: 'Write report' } },
    { type: 'text_delta', text: 'Approved' },
  ]);
  const session = await driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: '.' });
  const turn = await driver.startTurn(session, { identity, prompt: 'Work', onPermission: () => decision });
  const stream = turn.events[Symbol.asyncIterator]();
  await stream.next();
  expect((await stream.next()).value).toMatchObject({ type: 'permission_requested' });
  let advanced = false;
  const pending = stream.next().then((value) => { advanced = true; return value; });
  await Promise.resolve();
  expect(advanced).toBe(false);
  approve('allow');
  expect((await pending).value).toMatchObject({ type: 'permission_resolved', decision: 'allow' });
  expect((await stream.next()).value).toMatchObject({ type: 'text_delta', text: 'Approved' });
});

test('interruption releases a pending permission and requires a clean handoff session', async () => {
  const driver = new ReplayDriver([
    { type: 'permission_requested', request: { requestId: 'permission-1', description: 'Write' } },
    { type: 'text_delta', text: 'Must not run' },
  ]);
  const options = { taskId: 'task', runnerId: 'runner', cwd: '.' };
  const session = await driver.startSession(options);
  const turn = await driver.startTurn(session, { identity, prompt: 'Work', onPermission: () => new Promise(() => {}) });
  const stream = turn.events[Symbol.asyncIterator]();
  await stream.next();
  await stream.next();
  expect(await driver.steerTask(turn, identity, 'Change direction')).toEqual({ status: 'rejected', reason: 'unsupported', requiresHandoff: true });
  const pending = stream.next();
  await driver.interruptTurn(turn, identity);
  expect((await pending).value).toMatchObject({ type: 'turn_completed', status: 'interrupted' });
  expect((await stream.next()).done).toBe(true);
  await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
  const clean = await driver.startSession(options);
  expect(clean.sessionId).not.toBe(session.sessionId);
});

test('Workspace, owner and all execution revision fields fence control commands', async () => {
  const driver = new ReplayDriver([{ type: 'text_delta', text: 'original' }]);
  const session = await driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: '.' });
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  for (const stale of [
    { ...identity, workspaceId: 'other' }, { ...identity, ownerIncarnation: 'old-owner' },
    { ...identity, runId: 'old' }, { ...identity, runEpoch: 0 },
    { ...identity, expectedTurnId: 'old' }, { ...identity, requirementRevision: 0 },
  ]) {
    expect(await driver.steerTask(turn, stale, 'Change')).toMatchObject({ status: 'rejected', reason: 'stale_identity', requiresHandoff: false });
    await expect(driver.interruptTurn(turn, stale)).rejects.toThrow('stale_identity');
  }
  const events = [];
  for await (const event of turn.events) events.push(event);
  expect(events.at(-1)).toMatchObject({ status: 'completed' });
});

test('lost write receipt disconnect is terminal and cannot replay in the old session', async () => {
  const driver = new ReplayDriver([
    { type: 'text_delta', text: 'Write submitted' },
    { type: 'disconnected', writeReceipt: 'lost' },
    { type: 'write_receipt', operationId: 'write-1', path: 'report.md' },
  ]);
  const options = { taskId: 'task', runnerId: 'runner', cwd: '.' };
  const session = await driver.startSession(options);
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  const events = [];
  for await (const event of turn.events) events.push(event);
  expect(events.map((event) => event.type)).toEqual(['turn_started', 'text_delta', 'disconnected', 'turn_completed']);
  expect(events[2]).toMatchObject({ writeReceipt: 'lost', retrySafe: false });
  expect(events[3]).toMatchObject({ status: 'failed', reason: 'disconnected' });
  await expect(driver.startTurn(session, { identity, prompt: 'Retry' })).rejects.toThrow('session_not_reusable');
});

test('native usage stays separate from occupancy and compaction permits monotonic lifetime accounting', async () => {
  const driver = new ReplayDriver([
    { type: 'usage', lifetime: { totalTokens: 24559, inputTokens: 24554, outputTokens: 5, cachedInputTokens: 3840 }, contextWindowTokens: 258400 },
    { type: 'provider_compaction', reason: 'compaction' },
    { type: 'usage', lifetime: { totalTokens: 24569, inputTokens: 24560, outputTokens: 9 }, contextTokens: 100 },
  ]);
  const session = await driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: '.' });
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  const events = [];
  for await (const event of turn.events) events.push(event);
  expect(events[1]).not.toHaveProperty('contextTokens');
  expect(events[2]).toMatchObject({ type: 'provider_compaction', reason: 'compaction' });
  expect(events[3]).toMatchObject({ type: 'usage', lifetime: { totalTokens: 24569 }, contextTokens: 100 });
  const second = await driver.startTurn(session, { identity: { ...identity, expectedTurnId: 'turn-2' }, prompt: 'More' });
  await expect((async () => { for await (const event of second.events) { void event; } })())
    .rejects.toThrow('non_monotonic_usage');
});

test('replay snapshots scripts and recursively freezes public usage and permission data', async () => {
  const lifetime = { totalTokens: 10, inputTokens: 8, outputTokens: 2 };
  const steps = [{ type: 'usage' as const, lifetime }];
  const driver = new ReplayDriver(steps);
  lifetime.totalTokens = 999;
  steps.push({ type: 'usage', lifetime: { totalTokens: 1000, inputTokens: 900, outputTokens: 100 } });
  const session = await driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: '.' });
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  const events = [];
  for await (const event of turn.events) events.push(event);
  expect(events).toHaveLength(3);
  expect(events[1]).toMatchObject({ type: 'usage', lifetime: { totalTokens: 10 } });
  if (events[1]?.type === 'usage') expect(Object.isFrozen(events[1].lifetime)).toBe(true);
});

test('different replay drivers allocate distinct session identities for handoff', async () => {
  const first = new ReplayDriver([]);
  const second = new ReplayDriver([]);
  const options = { taskId: 'task', runnerId: 'runner', cwd: '.' };
  const a = await first.startSession(options);
  const b = await second.startSession({ ...options, runnerId: 'other-runner' });
  expect(a.sessionId).not.toBe(b.sessionId);
});

test('session resume is limited to its bound Task and Runner and active sessions cannot dispatch twice', async () => {
  const driver = new ReplayDriver([]);
  const options = { taskId: 'task', runnerId: 'runner', cwd: '.' };
  const session = await driver.startSession(options);
  await expect(driver.resumeSession(session, { ...options, taskId: 'other' })).rejects.toThrow('session_binding_mismatch');
  await expect(driver.resumeSession(session, { ...options, runnerId: 'other' })).rejects.toThrow('session_binding_mismatch');
  const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
  await expect(driver.startTurn(session, { identity, prompt: 'Again' })).rejects.toThrow('session_not_reusable');
  for await (const event of turn.events) { void event; }
  expect(await driver.resumeSession(session, options)).toBe(session);
  await driver.closeSession(session);
  await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
});
