import { AgentDoctor, ReplayDriver, type ExecutionIdentity, type NormalizedAgentEvent } from '../index.js';

async function replayDemo() {
  const identity: ExecutionIdentity = { workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: 'demo-1', runEpoch: 1, expectedTurnId: 'turn-1', requirementRevision: 1 };
  const driver = new ReplayDriver([
    { type: 'permission_requested', request: { requestId: 'approval-1', description: 'Draft report' } },
    { type: 'text_delta', text: 'Report drafted; review next' },
    { type: 'text_delta', text: 'Suppressed by interruption' },
  ]);
  const options = { taskId: 'demo-task', runnerId: 'runner-1', cwd: '.' };
  const session = await driver.startSession(options);
  const turn = await driver.startTurn(session, { identity, prompt: 'Draft report', onPermission: async () => 'allow' });
  const events: NormalizedAgentEvent[] = [];
  for await (const event of turn.events) {
    events.push(event);
    if (event.type === 'text_delta') await driver.interruptTurn(turn, identity);
  }
  const receiver = new ReplayDriver((request) => [{ type: 'text_delta', text: `Received: ${request.handoff}` }]);
  const next = await receiver.startSession({ ...options, runnerId: 'runner-2' });
  const received = await receiver.startTurn(next, { identity: { ...identity, runId: 'demo-2', expectedTurnId: 'turn-2' }, prompt: 'Review', handoff: 'Report drafted; review next' });
  const handoff: NormalizedAgentEvent[] = [];
  for await (const event of received.events) handoff.push(event);
  await driver.closeSession(session);
  await receiver.closeSession(next);
  return { events, handoff };
}

async function doctorDemo() {
  const doctor = new AgentDoctor({
    discover: async (command) => [`/controlled/${command}`],
    version: async (path) => path.endsWith('codex') ? 'codex-cli 0.178.0' : '1.0.0',
    authenticate: async () => ({ status: 'unknown', guidance: 'Controlled demo: no real authentication probe.' }),
    handshake: async () => ({ status: 'ok', guidance: 'Controlled demo handshake only.' }),
  });
  return doctor.diagnose([
    { command: 'codex', identity: 'codex', capabilities: ['native'], versionPolicy: { minInclusive: '0.177.4', maxExclusive: '0.177.5', evidence: 'Demo policy admits only the M0 measured release; no broader range is proven.' } },
    { command: 'codex-acp', identity: 'codex', capabilities: ['acp'], versionPolicy: { minInclusive: '1.0.0', maxExclusive: '1.0.1', evidence: 'Synthetic demo fixture policy; not a production support claim.' } },
  ]);
}

console.log(JSON.stringify({ mode: 'offline-controlled', replay: await replayDemo(), doctor: await doctorDemo() }, null, 2));
