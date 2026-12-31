import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { alive, ownedTree } from './owned-processes.js';
import { captureCleanup } from './cleanup-evidence.js';
import { AcpDriver, CodexAppServerDriver, ReplayDriver, StdioTransport, type AgentDriver, type ExecutionIdentity, type SessionHandle } from '../src/index.js';
const identity: ExecutionIdentity = { workspaceId: 'workspace-1', ownerIncarnation: 'owner-1', runId: 'run-1', runEpoch: 1, expectedTurnId: 'turn-1', requirementRevision: 1 };
const options = { taskId: 'task-1', runnerId: 'runner-1', cwd: process.cwd() };
export const command = (protocol: string, mode = 'text') => ({ command: process.execPath,
  args: ['--import', 'tsx', fileURLToPath(new URL('./native-peer.ts', import.meta.url)), protocol, mode], timeoutMs: 5000 });
const drivers: [string, () => AgentDriver][] = [
  ['Replay', () => new ReplayDriver([{ type: 'text_delta', text: 'Hello' }])],
  ['Codex', () => new CodexAppServerDriver(command('codex'))],
  ['ACP', () => new AcpDriver(command('acp'))],
];

test.skipIf(process.platform !== 'win32').each(drivers.filter(([name]) => name !== 'Replay'))('%s retries failed process cleanup while keeping its Session closed', async (_, create) => {
  const driver = create(); let session: SessionHandle | undefined, passed = false;
  let restore: (() => void) | undefined;
  try {
    session = await driver.startSession(options);
    const cleanup = vi.spyOn(StdioTransport.prototype as unknown as { windowsTree(root: number): Promise<number[]> }, 'windowsTree')
      .mockRejectedValue(new Error('cleanup_inspection_failed'));
    restore = () => cleanup.mockRestore();
    await expect(driver.closeSession(session)).rejects.toThrow('cleanup_inspection_failed');
    await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
    cleanup.mockRestore();
    await driver.closeSession(session);
    passed = true;
  } finally {
    restore?.();
    if(session){if(passed)await driver.closeSession(session);else await driver.closeSession(session).catch(()=>{});}
  }
});

test.each(['missing', 'null', 'array', 'scalar'])('Codex ignores unknown requests with %s params before decoding them', async shape => {
  const driver = new CodexAppServerDriver(command('codex', `future-request-${shape}`));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, {identity, prompt: 'Continue after a future request'});
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({type: 'text_delta', text: 'Hello'}));
    expect(events).toContainEqual(expect.objectContaining({type: 'turn_completed', status: 'completed'}));
    expect(events.some(event => event.type === 'turn_completed' && event.reason === 'invalid_provider_event')).toBe(false);
  } finally { await captureCleanup(`codex-future-request-${shape}`,()=>driver.closeSession(session)); }
});

test('Codex answers unknown requests before the peer replies to turn/start', async () => {
  const driver = new CodexAppServerDriver(command('codex', 'early-future-request'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Continue after an early future request' }), events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'Hello' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'turn_completed', status: 'completed' }));
  } finally { await driver.closeSession(session); }
}, 10000);

test('Codex still rejects malformed parameters for a supported approval request', async () => {
  const driver = new CodexAppServerDriver(command('codex', 'malformed-approval'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, {identity, prompt: 'Reject malformed approval'}), events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({type: 'turn_completed', status: 'failed', reason: 'invalid_provider_event'}));
  } finally { await driver.closeSession(session); }
});

test.each(['codex', 'acp'])('%s selects HTTP MCP only with advertised support and otherwise uses the thin bridge', async protocol => {
  for (const mode of ['mcp-http', 'mcp-stdio']) {
    const settings = { ...command(protocol, mode), vaneMcp: { url: 'http://127.0.0.1:1420/mcp', bridge: { command: process.execPath, args: [] } } };
    const driver = protocol === 'codex' ? new CodexAppServerDriver(settings) : new AcpDriver(settings);
    const session = await driver.startSession(options);
    try {
      const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
      const events = [];
      for await (const event of turn.events) events.push(event);
      expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'MCP injected' }));
    } finally { await captureCleanup(`${protocol}-${mode}`,()=>driver.closeSession(session)); }
  }
});

test('Codex future notifications and old native turns remain audit-only during core dispatch', async () => {
  const driver = new CodexAppServerDriver(command('codex', 'future'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: 'provider_audit', reason: 'unknown_event' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'provider_audit', reason: 'stale_event' }));
    expect(events.filter(event => event.type === 'text_delta')).toMatchObject([{ text: 'Hello' }]);
    expect(events.at(-1)).toMatchObject({ type: 'turn_completed', status: 'completed' });
  } finally { await driver.closeSession(session); }
});

test.each(['codex', 'acp'])('%s denies and sanitizes stale native permission requests into audit', async protocol => {
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'stale-permission')) : new AcpDriver(command(protocol, 'stale-permission'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work', onPermission: async () => { throw new Error('must not ask for stale permission'); } });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: 'provider_audit', reason: 'stale_event' }));
    expect(events.some(event => event.type === 'permission_requested')).toBe(false);
    expect(JSON.stringify(events)).not.toMatch(/secret-command|secret-path/);
  } finally { await driver.closeSession(session); }
});
test.each(drivers)('%s dispatch streams text bound to an immutable caller execution identity', async (_, factory) => {
  const driver = factory();
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toMatchObject([{ type: 'turn_started', identity }, { type: 'text_delta', text: 'Hello', identity }, { type: 'turn_completed', status: 'completed', identity }]);
    expect(Object.isFrozen(turn.identity)).toBe(true);
  } finally { await driver.closeSession(session); }
});
test.each(['codex', 'acp'])('%s abandoning buffered completed output still taints the session', async (protocol) => {
  let permission!: () => void;
  let permissionRequested!: () => void;
  const requested = new Promise<void>((resolve) => { permissionRequested = resolve; });
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'permission')) : new AcpDriver(command(protocol, 'permission'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work', onPermission: () => { permissionRequested(); return new Promise<'allow'>((resolve) => { permission = () => resolve('allow'); }); } });
    await requested;
    permission();
    // Observe provider completion through the public control contract before reading.
    await expect.poll(async () => (await driver.steerTask(turn, identity, 'Observe')).reason).toBe('turn_not_active');
    for await (const event of turn.events) { expect(event.type).toBe('turn_started'); break; }
    await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
  } finally { await driver.closeSession(session); }
});
test('ACP injects explicit session MCP configuration through the SDK', async () => {
  const driver = new AcpDriver({ ...command('acp', 'mcp'), mcpServers: [{ name: 'vane_test', command: process.execPath, args: [], env: [] }] });
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'MCP injected' }));
  } finally { await driver.closeSession(session); }
});
test.each(['no-resume', 'resume-error', 'load-only'])('ACP honors advertised resume support: %s', async (mode) => {
  const driver = new AcpDriver(command('acp', mode));
  const session = await driver.startSession(options);
  try {
    if (mode === 'load-only') expect(await driver.resumeSession(session, options)).toBe(session);
    else {
      await expect(driver.resumeSession(session, options)).rejects.toThrow(mode === 'no-resume' ? 'resume_unsupported' : 'acp_request_failed');
      await expect(driver.startTurn(session, { identity, prompt: 'Do not silently replace' })).rejects.toThrow('session_not_reusable');
    }
  } finally { await captureCleanup(`acp-${mode}`, () => driver.closeSession(session)); }
});
test.skipIf(process.platform !== 'win32')('owned descendants are removed even when the provider exits before cleanup', async () => {
  let root = 0;
  const driver = new CodexAppServerDriver({ ...command('codex', 'orphan'), onProcessStarted: (pid) => { root = pid; } });
  const session = await driver.startSession(options);
  const owned = await ownedTree(root);
  expect(owned.length).toBeGreaterThanOrEqual(3);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    for await (const event of turn.events) { void event; }
  } finally { await driver.closeSession(session); }
  expect(owned.filter(alive)).toEqual([]);
});
test.each(['codex', 'acp'])('%s interruption and close release a pending approval and permanently taint the old session', async (protocol) => {
  for (const action of ['interrupt', 'close']) {
    const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'permission')) : new AcpDriver(command(protocol, 'permission'));
    const session = await driver.startSession(options);
    try {
      const turn = await driver.startTurn(session, { identity, prompt: 'Work', onPermission: () => new Promise(() => {}) });
      const stream = turn.events[Symbol.asyncIterator]();
      await stream.next();
      expect((await stream.next()).value).toMatchObject({ type: 'permission_requested' });
      const pending = stream.next();
      if (action === 'interrupt') await driver.interruptTurn(turn, identity); else await driver.closeSession(session);
      expect((await pending).value).toMatchObject({ type: 'turn_completed', status: 'interrupted' });
      expect((await stream.next()).done).toBe(true);
      await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
    } finally { await driver.closeSession(session); }
  }
});
test.each(['codex', 'acp'])('%s disconnection is terminal, never automatically retried and cannot reuse the session', async (protocol) => {
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'disconnect')) : new AcpDriver(command(protocol, 'disconnect'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events.slice(-2)).toMatchObject([{ type: 'disconnected', retrySafe: false, writeReceipt: 'lost' }, { type: 'turn_completed', status: 'failed' }]);
    await expect(driver.startTurn(session, { identity, prompt: 'Retry' })).rejects.toThrow('session_not_reusable');
  } finally { await driver.closeSession(session); }
});
test.each(['codex', 'acp'])('%s abandoned streams close the provider and cannot dispatch in the old session', async (protocol) => {
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'hang')) : new AcpDriver(command(protocol, 'hang'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    for await (const event of turn.events) { expect(event.type).toBe('turn_started'); break; }
    await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
  } finally { await driver.closeSession(session); }
});
test.each(drivers)('%s rejects cross-Task/Runner resume and fences every identity field before interrupting', async (_, factory) => {
  const driver = factory();
  const session = await driver.startSession(options);
  try {
    for (const changed of [{ taskId: 'other' }, { runnerId: 'other' }]) await expect(driver.resumeSession(session, { ...options, ...changed })).rejects.toThrow('session_binding_mismatch');
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    await expect(driver.startTurn(session, { identity, prompt: 'Again' })).rejects.toThrow('session_not_reusable');
    for (const stale of [{ ...identity, workspaceId: 'other' }, { ...identity, ownerIncarnation: 'old' }, { ...identity, runId: 'old' }, { ...identity, runEpoch: 0 }, { ...identity, expectedTurnId: 'old' }, { ...identity, requirementRevision: 0 }]) {
      expect(await driver.steerTask(turn, stale, 'Change')).toMatchObject({ reason: 'stale_identity', requiresHandoff: false });
      await expect(driver.interruptTurn(turn, stale)).rejects.toThrow('stale_identity');
    }
    expect(await driver.steerTask(turn, identity, 'Change')).toEqual({ status: 'rejected', reason: 'unsupported', requiresHandoff: true });
    for await (const event of turn.events) { void event; }
    expect(await driver.resumeSession(session, options)).toBe(session);
    expect(await driver.steerTask(turn, identity, 'Change')).toMatchObject({ reason: 'turn_not_active' });
  } finally { await driver.closeSession(session); }
  await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
});
test.each(['codex', 'acp'])('%s uses native resume rather than silently replacing the session', async (protocol) => {
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'resume')) : new AcpDriver(command(protocol, 'resume'));
  const session = await driver.startSession(options);
  try {
    const resumed = await driver.resumeSession(session, options);
    expect(resumed).toBe(session);
    const turn = await driver.startTurn(resumed, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: 'Resumed' }));
  } finally { await driver.closeSession(session); }
});
test('Codex retains notifications received before the turn/start response', async () => {
  const driver = new CodexAppServerDriver(command('codex', 'early'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    expect(events).toMatchObject([{ type: 'turn_started' }, { type: 'text_delta', text: 'Hello' }, { type: 'turn_completed', status: 'completed' }]);
  } finally { await driver.closeSession(session); }
});
test('Codex injects MCP through thread config and a fresh driver has no registration', async () => {
  for (const injected of [true, false]) {
    const driver = new CodexAppServerDriver({ ...command('codex', 'mcp'), ...(injected ? { mcpServers: { vane_test: { command: process.execPath, args: [] } } } : {}) });
    const session = await driver.startSession(options);
    try {
      const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
      const events = [];
      for await (const event of turn.events) events.push(event);
      expect(events).toContainEqual(expect.objectContaining({ type: 'text_delta', text: injected ? 'MCP injected' : 'MCP absent' }));
    } finally { await driver.closeSession(session); }
  }
});
test.each(['codex', 'acp'])('%s suspends for permission, allows only the current request, and denies by default', async (protocol) => {
  for (const allow of [true, false]) {
    const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'permission')) : new AcpDriver(command(protocol, 'permission'));
    const session = await driver.startSession(options);
    try {
      let approve!: () => void;
      const pending = new Promise<'allow'>((resolve) => { approve = () => resolve('allow'); });
      const turn = await driver.startTurn(session, { identity, prompt: 'Work', ...(allow ? { onPermission: () => pending } : {}) });
      const stream = turn.events[Symbol.asyncIterator]();
      expect((await stream.next()).value).toMatchObject({ type: 'turn_started' });
      const request = (await stream.next()).value;
      expect(request).toMatchObject({ type: 'permission_requested', request: { description: 'Agent requests permission to execute a command.' } });
      expect(JSON.stringify(request)).not.toContain('secret');
      approve();
      expect((await stream.next()).value).toMatchObject({ type: 'permission_resolved', decision: allow ? 'allow' : 'deny' });
      const remainder = [];
      for await (const event of { [Symbol.asyncIterator]: () => stream }) remainder.push(event);
      expect(remainder.at(-1)).toMatchObject({ type: 'turn_completed', status: allow ? 'completed' : 'failed' });
      if (!allow) await expect(driver.resumeSession(session, options)).rejects.toThrow('session_not_reusable');
    } finally { await driver.closeSession(session); }
  }
});
test.each(['codex', 'acp'])('%s reports native accounting, occupancy and explicit compaction without conflating them', async (protocol) => {
  const driver = protocol === 'codex' ? new CodexAppServerDriver(command(protocol, 'usage')) : new AcpDriver(command(protocol, 'usage'));
  const session = await driver.startSession(options);
  try {
    const turn = await driver.startTurn(session, { identity, prompt: 'Work' });
    const events = [];
    for await (const event of turn.events) events.push(event);
    const usage = events.filter((event) => event.type === 'usage');
    if (protocol === 'codex') {
      expect(usage).toMatchObject([{ lifetime: { totalTokens: 24559, inputTokens: 24554, outputTokens: 5 }, lastCall: { totalTokens: 24559 }, contextWindowTokens: 258400 }]);
      expect(usage[0]).not.toHaveProperty('contextTokens');
    } else {
      expect(usage[0]).toMatchObject({ contextTokens: 0, contextWindowTokens: 1048576 });
      expect(usage[0]).not.toHaveProperty('lifetime');
      expect(usage.at(-1)).toMatchObject({ lifetime: { totalTokens: 17939 }, lastCall: { inputTokens: 17897, outputTokens: 42, reasoningOutputTokens: 40 } });
    }
    expect(events).toContainEqual(expect.objectContaining({ type: 'provider_compaction', reason: 'compaction' }));
  } finally { await driver.closeSession(session); }
});
