import * as processes from 'node:child_process';
import { expect, test, vi } from 'vitest';
import { ReplayDriver, type ExecutionIdentity } from '../src/index.js';

vi.mock('node:child_process', () => {
  const forbidden = () => vi.fn(() => { throw new Error('T05 forbids external CLI calls'); });
  return { spawn: forbidden(), spawnSync: forbidden(), exec: forbidden(), execSync: forbidden(), execFile: forbidden(), execFileSync: forbidden(), fork: forbidden() };
});

test('T05 dispatch, approval, interruption and handoff make zero external CLI calls', async () => {
  const identity: ExecutionIdentity = { workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: 'offline-1', runEpoch: 1, expectedTurnId: 'turn-1', requirementRevision: 1 };
  const driver = new ReplayDriver([
    { type: 'permission_requested', request: { requestId: 'approve-1', description: 'Write report' } },
    { type: 'text_delta', text: 'Report drafted' },
    { type: 'text_delta', text: 'Must not appear' },
  ]);
  const options = { taskId: 'task-1', runnerId: 'runner-1', cwd: '.' };
  const session = await driver.startSession(options);
  const turn = await driver.startTurn(session, { identity, prompt: 'Draft report', onPermission: async () => 'allow' });
  const stream = turn.events[Symbol.asyncIterator]();
  await stream.next();
  expect((await stream.next()).value).toMatchObject({ type: 'permission_requested' });
  expect((await stream.next()).value).toMatchObject({ type: 'permission_resolved', decision: 'allow' });
  const drafted = (await stream.next()).value;
  expect(drafted).toMatchObject({ type: 'text_delta', text: 'Report drafted' });
  expect(await driver.steerTask(turn, identity, 'Hand off')).toMatchObject({ status: 'rejected', requiresHandoff: true });
  await driver.interruptTurn(turn, identity);
  expect((await stream.next()).value).toMatchObject({ type: 'turn_completed', status: 'interrupted' });
  expect((await stream.next()).done).toBe(true);
  const receiver = new ReplayDriver((request) => [{ type: 'text_delta', text: `Received: ${request.handoff}` }]);
  const next = await receiver.startSession({ ...options, runnerId: 'runner-2' });
  const received = await receiver.startTurn(next, { identity: { ...identity, runId: 'offline-2', expectedTurnId: 'turn-2' }, prompt: 'Continue', handoff: 'Report drafted; review next' });
  const events = [];
  for await (const event of received.events) events.push(event);
  expect(events[1]).toMatchObject({ type: 'text_delta', text: 'Received: Report drafted; review next' });
  expect(events.at(-1)).toMatchObject({ type: 'turn_completed', status: 'completed' });
  for (const operation of Object.values(processes)) expect(operation).not.toHaveBeenCalled();
});
