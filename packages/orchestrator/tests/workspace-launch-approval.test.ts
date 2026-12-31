import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ReplayDriver, type RuntimeStart } from '@vane/agent-gateway';
import {
  ResourceCoordinator, RunnerRegistry, RuntimeStore, SessionManager, TaskService,
  WorkspaceDispatcher, WorkspaceService, type ManagedTask,
} from '../src/index.js';

// Real dispatcher, registry, SQLite and Git; only ownership locks and approval evidence are synthetic.
async function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vane-launch-approval-')));
  const source = join(root, 'source'); mkdirSync(source);
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=0', '-C', source, ...args,
  ], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'fixture');
  writeFileSync(join(source, 'code'), 'baseline'); git('add', '.'); git('commit', '-m', 'baseline');
  const store = new RuntimeStore(join(root, 'runtime.db'));
  store.putProject({ id: 'p', name: 'fixture', cwd: source });
  const registry = new RunnerRegistry(store);
  const runnerInput = { name: 'fixture', driverType: 'codex_app_server' as const,
    command: [process.execPath, 'approved-argument'], maxConcurrency: 2, contextPolicy: { contextWindowTokens: 1000 } };
  registry.create({ ...runnerInput, id: 'runner' }); registry.create({ ...runnerInput, id: 'other' });
  const sessions = new SessionManager(store, registry, () => new ReplayDriver([]));
  const tasks = new TaskService(store, sessions, 'fixture-owner', async () => ({ prompt: 'fixture', evidence: {} }), () => {});
  const locks = { async acquire() { return { release: async () => {}, onLost: () => () => {} }; } };
  const workspaces = new WorkspaceService(store, { locks });
  const approval = { platform: process.platform, implementationVersion: 'pure-contract-only', evidenceId: 'synthetic',
    controlledStart: true as const, ownership: true as const, physicalStop: true as const,
    approvalId: 'fixture-approval', command: process.execPath, args: ['approved-argument'] };
  let duringApproval: (() => void) | undefined;
  const dispatcher = new WorkspaceDispatcher(store, workspaces, new ResourceCoordinator(), async () => {
    duringApproval?.(); return approval;
  });
  tasks.create({ id: 'a', projectId: 'p', runnerId: 'runner', goal: 'write', cwd: source, sourceCwd: source, workspaceMode: 'worktree' });
  const copy = await workspaces.prepare({ taskId: 'a', workspaceId: 'wa', operationId: 'opa', sourceCwd: source,
    selectedCommit: git('rev-parse', 'HEAD'), controlRoot: join(root, 'control') });
  tasks.bindWorkspace('a', copy, { workspaceId: copy.id, cwd: copy.cwd, baselineSha: copy.baselineSha, writeBoundary: copy.cwd });
  const identity = { workspaceId: copy.id, ownerIncarnation: 'dispatch-owner', runId: 'runa',
    runEpoch: copy.ownerEpoch + 1, expectedTurnId: 'turna', requirementRevision: 1 };
  const pending: ManagedTask = { ...tasks.require('a'), state: 'queued', dispatch: { phase: 'pending', dueAt: 0, identity } };
  store.putTask(pending);
  const sending: ManagedTask = { ...pending, dispatch: { ...pending.dispatch!, phase: 'sending' } };
  const begin = () => dispatcher.begin(pending, new AbortController().signal);
  const finalize = async () => {
    store.putTask(sending);
    store.putRun({ id: identity.runId, taskId: 'a', runnerId: 'runner', identity, status: 'starting', holdsSlot: true });
    await dispatcher.finalize(sending);
  };
  return { store, registry, workspaces, dispatcher, pending, sending, approval, begin, finalize,
    duringApproval(callback: () => void) { duringApproval = callback; },
    async close() {
      try { await dispatcher.finish(sending, true); }
      finally { await workspaces.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
    } };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const changes: [string, (f: Fixture) => void][] = [
  ['command', f => { f.registry.update('runner', { command: ['unapproved-command', 'approved-argument'] }); }],
  ['arguments', f => { f.registry.update('runner', { command: [process.execPath, 'unapproved-argument'] }); }],
  ['driver', f => { f.registry.update('runner', { driverType: 'replay' }); }],
  ['disabled', f => { f.registry.update('runner', { enabled: false }); }],
  ['task runner', f => { f.store.putTask({ ...f.sending, runnerId: 'other' }); }],
];

test('unchanged approved launch remains authorized and each returned request owns its arguments', async () => {
  const f = await fixture();
  try {
    await f.begin(); await f.finalize();
    const first = f.dispatcher.runtimeRequest(f.sending)!;
    const second = f.dispatcher.runtimeRequest(f.sending)!;
    expect(f.dispatcher.isAuthorized(first)).toBe(true);
    expect(second.args).toEqual(['approved-argument']); expect(first.args).not.toBe(second.args);
  } finally { await f.close(); }
});

test.each(changes)('final admission rejects a changed %s and refuses to construct a new request', async (_name, change) => {
  const f = await fixture();
  try {
    await f.begin(); await f.finalize(); const request = f.dispatcher.runtimeRequest(f.sending)!;
    change(f);
    expect(f.dispatcher.isAuthorized(request)).toBe(false);
    expect(() => f.dispatcher.runtimeRequest(f.sending)).toThrow();
  } finally { await f.close(); }
});

test.each(['command', 'arguments', 'caller mutation', 'forged serialization'] as const)('final admission rejects %s tampering with the same execution identity', async kind => {
  const f = await fixture();
  try {
    await f.begin(); await f.finalize(); const request = f.dispatcher.runtimeRequest(f.sending)!;
    let changed: RuntimeStart;
    if (kind === 'command') changed = { ...request, command: 'unapproved-command' };
    else if (kind === 'caller mutation') { request.args![0] = 'unapproved-argument'; changed = request; }
    else {
      const args = ['unapproved-argument'];
      if (kind === 'forged serialization') Object.assign(args, { toJSON: () => ['approved-argument'] });
      changed = { ...request, args };
    }
    expect(f.dispatcher.isAuthorized(changed)).toBe(false);
    expect(f.dispatcher.isAuthorized(f.dispatcher.runtimeRequest(f.sending)!)).toBe(true);
  } finally { await f.close(); }
});

test.each(['approval', 'reservation', 'finalization'] as const)('Runner change during awaited %s cannot inherit approval', async boundary => {
  const f = await fixture();
  const change = () => { f.registry.update('runner', { command: [process.execPath, 'unapproved-argument'] }); };
  try {
    if (boundary === 'approval') {
      f.duringApproval(change); await expect(f.begin()).rejects.toThrow('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    } else if (boundary === 'reservation') {
      const original = f.workspaces.reserveExecution.bind(f.workspaces);
      vi.spyOn(f.workspaces, 'reserveExecution').mockImplementationOnce(async (...args) => { const result = await original(...args); change(); return result; });
      await expect(f.begin()).rejects.toThrow('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    } else {
      await f.begin(); const original = f.workspaces.finalizeExecution.bind(f.workspaces);
      vi.spyOn(f.workspaces, 'finalizeExecution').mockImplementationOnce(async (...args) => { const result = await original(...args); change(); return result; });
      await expect(f.finalize()).rejects.toThrow('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    }
  } finally { await f.close(); }
});

test('forged approval serialization does not approve different arguments', async () => {
  const f = await fixture();
  try {
    f.approval.args[0] = 'unapproved-argument'; Object.assign(f.approval.args, { toJSON: () => ['approved-argument'] });
    await expect(f.begin()).rejects.toThrow('WORKSPACE_CODE_WRITE_APPROVAL_REQUIRED');
  } finally { await f.close(); }
});
