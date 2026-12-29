import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ReplayDriver } from '../../agent-gateway/src/index.js';
import { RuntimeStore, RunnerRegistry, SessionManager, TaskService } from '../src/index.js';

const privateError = new Error('OS denied C:\\private-review-source\\secret.txt token=review-secret');
function fixture(prepare: ConstructorParameters<typeof TaskService>[3], driver = new ReplayDriver([])) {
  const root = mkdtempSync(join(tmpdir(), 'vane-task-errors-'));
  const store = new RuntimeStore(join(root, 'workspace.db'));
  store.putProject({ id: 'p', name: 'P', cwd: root });
  const registry = new RunnerRegistry(store);
  registry.create({ id: 'r', name: 'Replay', driverType: 'replay', contextPolicy: { contextWindowTokens: 1000 } });
  const sessions = new SessionManager(store, registry, () => driver);
  const tasks = new TaskService(store, sessions, 'owner', prepare, () => {});
  tasks.create({ id: 't', projectId: 'p', runnerId: 'r', goal: 'Check', cwd: root, sourceCwd: root });
  return { root, store, sessions, tasks, async close() { await tasks.close(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
function expectSafe(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain('private-review-source');
  expect(text).not.toContain('review-secret');
  expect(text).not.toContain('OS denied');
}

test('task preparation failure persists a safe correlated diagnostic across ledger reopen', async () => {
  const f = fixture(async () => { throw privateError; });
  try {
    f.tasks.dispatch('t');
    await vi.waitFor(() => expect(f.tasks.require('t').pauseReason).toBeDefined());
    const task = f.tasks.require('t');
    expectSafe(task);
    expect(task.pauseReason).toMatch(/^TASK_EXECUTION_FAILED \[error:[a-f0-9-]+\]$/);
    const reopened=new RuntimeStore(join(f.root,'workspace.db'));
    try { expectSafe(reopened.getTask('t'));expect(reopened.getTask('t')).toEqual(task);
      expectSafe(reopened.listDriverAudit(task.dispatch!.identity.runId));
      expect(reopened.listDriverAudit(task.dispatch!.identity.runId)).toHaveLength(1);
    } finally { reopened.close(); }
  } finally { await f.close(); }
});

test('task interruption failure persists only safe diagnostics', async () => {
  const f = fixture(async () => ({ prompt: 'Check', evidence: {} }));
  try {
    const identity = { workspaceId: 'w', ownerIncarnation: 'o', runId: 'run', runEpoch: 1, expectedTurnId: 'turn', requirementRevision: 1 };
    f.store.putTask({ ...f.tasks.require('t'), state: 'active', dispatch: { phase: 'sent', dueAt: 0, identity }, resource: { status: 'active' } });
    vi.spyOn(f.sessions, 'interruptRun').mockRejectedValue(privateError);
    await f.tasks.stop('t', identity);
    expect(f.tasks.require('t').stopStatus).toBe('unknown');
    expectSafe(f.tasks.require('t'));
    expectSafe(f.store.listDriverAudit(identity.runId));
  } finally { await f.close(); }
});

test('superseded preparation errors remain audit-only and never persist raw diagnostics',async()=>{
  let reject!: (error:Error)=>void,started!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const f=fixture(()=>{started();return new Promise((_,failed)=>{reject=failed;});});
  try{
    f.tasks.dispatch('t');await ready;
    const task=f.tasks.require('t'),identity=task.dispatch!.identity;
    f.store.putTask({...task,dispatch:{...task.dispatch!,identity:{...identity,runEpoch:2,expectedTurnId:'replacement'}}});
    reject(privateError);
    await vi.waitFor(()=>expect(f.store.listDriverAudit(identity.runId)).toHaveLength(1));
    expectSafe(f.store.listDriverAudit(identity.runId));expect(f.tasks.require('t').pauseReason).toBeUndefined();
  }finally{await f.close();}
});

test('provider terminal failure text is normalized before entering task diagnostics',async()=>{
  class FailedReplay extends ReplayDriver {
    override async startTurn(...args:Parameters<ReplayDriver['startTurn']>){
      const turn=await super.startTurn(...args);
      return {...turn,events:(async function*(){for await(const event of turn.events)yield event.type==='turn_completed'
        ?{...event,status:'failed' as const,reason:privateError.message}:event;})()};
    }
  }
  const driver=new FailedReplay([]);
  const f=fixture(async()=>({prompt:'Check',evidence:{}}),driver);
  try{
    f.tasks.dispatch('t');await vi.waitFor(()=>expect(f.tasks.require('t').pauseReason).toBeDefined());
    expectSafe(f.tasks.require('t'));expect(f.tasks.require('t').pauseReason).toMatch(/^TASK_TURN_FAILED \[error:/);
  }finally{await f.close();}
});
