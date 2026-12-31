import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ExecutionIdentity } from '@vane/agent-gateway';
import type { RuntimeStore } from '../src/store/runtime-store.js';
import type { CreateTaskInput, ManagedTask, TaskService } from '../src/tasks/task-service.js';
import { RunbookService } from '../src/runbook/runbook-service.js';

/** No SQLite, SessionManager, native supervisor or real elapsed-time waits. */
function fixture(concurrency = 1, stopUnknown = false) {
  const root = mkdtempSync(join(tmpdir(), 'vane-runbook-budget-')), source = join(root, 'source'); mkdirSync(source);
  let now = 0;
  const scheduled = new Set<{ at: number; action: () => void }>();
  const clock = { now: () => now, schedule(action: () => void, delay: number) {
    const timer = { at: now + delay, action }; scheduled.add(timer); return () => { scheduled.delete(timer); };
  } };
  const records = new Map<string, ManagedTask>(), attention = new Map<string, { id: string; taskId: string; data: Record<string, unknown> }>();
  const runs = new Map<string, { status: string; holdsSlot: boolean }>();
  const settlements = new Map<string, (task: ManagedTask) => void>();
  const admitted: string[] = [], stopped: { id: string; identity?: ExecutionIdentity; reason?: string }[] = [];
  const store = {
    getRunner: () => ({ enabled: true, maxConcurrency: concurrency }),
    getRun: (id: string) => runs.get(id), addTaskEdge: () => {},
    putTask: (task: ManagedTask) => { records.set(task.id, structuredClone(task)); },
    getAttentionItem: (id: string) => attention.get(id), listAttentionItems: () => [...attention.values()],
    putAttentionItem: (item: { id: string; taskId: string; data: Record<string, unknown> }) => { attention.set(item.id, structuredClone(item)); },
  };
  const tasks = {
    create(input: CreateTaskInput): ManagedTask {
      const task: ManagedTask = { id: `task-${records.size}`, projectId: 'p', kind: 'general', runnerId: input.runnerId,
        cwd: input.cwd, goal: input.goal, state: 'draft', acceptance: [], frozenPaths: [], repeatMetrics: { sameBasisRepeats: 0, necessaryRechecks: 0 },
        workspace: { id: `workspace-${records.size}`, mode: 'external_proposal', sourceCwd: source }, requirementRevision: 1,
        trigger_meta_json: input.triggerMeta ?? null, completionPolicy: input.completionPolicy ?? 'automatic',
        quotas: { turns: 20, wallClockMs: 300_000, automaticContinuations: 2 }, turns: 0, automaticContinuations: 0, elapsedMs: 0,
        resource: { status: 'idle' }, handoff: { verified: [], claims: [], unresolved: [] } };
      store.putTask(task); return task;
    },
    require(id: string) { const task = records.get(id); if (!task) throw new Error('TASK_NOT_FOUND'); return task; },
    dispatch(id: string) {
      const task = this.require(id), identity: ExecutionIdentity = { workspaceId: task.workspace.id, runId: id,
        runEpoch: 1, ownerIncarnation: 'owner', expectedTurnId: id, requirementRevision: 1 };
      admitted.push(id); runs.set(id, { status: 'running', holdsSlot: true });
      store.putTask({ ...task, state: 'active', dispatch: { phase: 'sent', dueAt: now, identity }, resource: { status: 'active' } });
    },
    waitForSettlement(id: string) { return new Promise<ManagedTask>(resolve => { settlements.set(id, resolve); }); },
    async closeForArtifact(id: string) {
      const task = this.require(id); if (task.state !== 'done' || task.resource.status !== 'idle' || task.stopStatus) throw new Error('TASK_ARTIFACT_NOT_READY'); return task;
    },
    async stop(id: string, identity?: ExecutionIdentity, reason = 'stop_requested') {
      stopped.push({ id, ...(identity ? { identity } : {}), reason }); const task = this.require(id);
      store.putTask({ ...task, stopStatus: stopUnknown ? 'unknown' : 'confirmed', resource: { status: stopUnknown ? 'unknown' : 'idle' }, pauseReason: reason });
      if (!stopUnknown) runs.set(id, { status: 'interrupted', holdsSlot: false });
      settlements.get(id)?.(this.require(id)); settlements.delete(id);
    },
  };
  const open = () => new RunbookService(store as unknown as RuntimeStore, tasks as unknown as TaskService, join(root, 'runbooks'), () => {}, undefined, clock);
  const service = open(), book = service.create({ projectId: 'p', goal: 'Compare', sourceCwd: source, writerRunnerIds: ['r', 'r'] });
  async function flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
  async function advance(ms: number, fire = true) {
    now += ms;
    if (fire) for (const timer of [...scheduled]) if (timer.at <= now) { scheduled.delete(timer); timer.action(); }
    await flush();
  }
  async function finish(id: string, content = 'proposal') {
    const task = tasks.require(id); store.putTask({ ...task, state: 'done', resource: { status: 'idle' }, handoff: { verified: [], claims: [content], unresolved: [] } });
    runs.set(id, { status: 'completed', holdsSlot: false }); settlements.get(id)?.(tasks.require(id)); settlements.delete(id); await flush();
  }
  return { root, store, tasks, service, book, open, admitted, stopped, runs, records, scheduled, advance, finish, flush,
    async close() { await service.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('serial 200s proposals share a persisted 300s parent budget and cannot dispatch synthesis', async () => {
  const f = fixture(); try {
    const result = f.service.execute(f.book.id); await f.flush(); expect(f.admitted).toEqual([f.book.steps[0]!.taskId]);
    await f.advance(200_000); await f.finish(f.admitted[0]!); expect(f.admitted).toHaveLength(2);
    await f.advance(100_000);
    expect(f.service.require(f.book.id).status).toBe('recovery');
    expect((await result).status).toBe('recovery'); expect(f.service.require(f.book.id).reason).toBe('wall_clock_quota');
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000); expect(f.admitted).toHaveLength(2);
    expect(f.stopped).toEqual([{ id: f.admitted[1], identity: f.tasks.require(f.admitted[1]!).dispatch!.identity, reason: 'wall_clock_quota' }]);
    expect(f.tasks.require(f.book.taskId).dispatch).toBeUndefined(); expect(f.runs.has(f.book.taskId)).toBe(false);
  } finally { await f.close(); }
});

test('concurrent proposals count wall time once and synthesis gets the remaining budget', async () => {
  const f = fixture(2); try {
    const result = f.service.execute(f.book.id); await f.flush(); expect(f.admitted).toHaveLength(2);
    await f.advance(200_000); await Promise.all(f.admitted.slice().map(id => f.finish(id)));
    expect(f.admitted).toHaveLength(3); expect(f.stopped).toHaveLength(0);
    await f.advance(99_999); expect(f.stopped).toHaveLength(0);
    await f.advance(1); expect((await result).reason).toBe('wall_clock_quota'); expect(f.admitted).toHaveLength(3);
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000); expect(f.stopped.map(item => item.id)).toEqual([f.admitted[2]]);
  } finally { await f.close(); }
});

test('pre-admission check fences the next serial child at the exact budget boundary even if the timer is late', async () => {
  const f = fixture(); try {
    const result = f.service.execute(f.book.id); await f.flush(); await f.advance(300_000, false); await f.finish(f.admitted[0]!);
    expect((await result).reason).toBe('wall_clock_quota'); expect(f.admitted).toHaveLength(1); expect(f.stopped).toHaveLength(0);
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000);
  } finally { await f.close(); }
});

test('unknown child stop stays fenced, retains its slot and cannot be resumed or frozen', async () => {
  const f = fixture(1, true); try {
    const result = f.service.execute(f.book.id); await f.flush(); await f.advance(300_000); const ended = await result;
    const child = f.tasks.require(f.admitted[0]!); expect(child.stopStatus).toBe('unknown'); expect(child.resource.status).toBe('unknown');
    expect(f.runs.get(child.id)?.holdsSlot).toBe(true); expect(ended.artifacts).toEqual([]); expect(f.admitted).toHaveLength(1);
    expect(() => f.service.resume(ended.id, ended.revision)).toThrow('TASK_RECONCILIATION_REQUIRED');
  } finally { await f.close(); }
});

test('active exhaustion interrupts every concurrent writer through the physical Task stop boundary', async () => {
  const f = fixture(2); try {
    const result = f.service.execute(f.book.id); await f.flush(); expect(f.admitted).toHaveLength(2);
    await f.advance(300_000); const ended = await result;
    expect(ended.reason).toBe('wall_clock_quota'); expect(ended.artifacts).toEqual([]); expect(f.admitted).toHaveLength(2);
    expect(f.stopped.map(item => item.id)).toEqual(f.admitted);
    for (const stop of f.stopped) { expect(stop.identity).toEqual(f.tasks.require(stop.id).dispatch!.identity); expect(stop.reason).toBe('wall_clock_quota'); }
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000); expect(f.runs.has(f.book.taskId)).toBe(false);
  } finally { await f.close(); }
});

test('completed execution settles its budget once and final human review wait consumes no runtime', async () => {
  const f = fixture(2); try {
    const result = f.service.execute(f.book.id); await f.flush(); await f.advance(10_000);
    await Promise.all(f.admitted.slice().map(id => f.finish(id))); await f.advance(20_000); await f.finish(f.admitted[2]!);
    await f.advance(30_000); await Promise.all(f.admitted.slice(3).map(id => f.finish(id, '{"verdict":"pass","issues":[]}')));
    const ended = await result; expect(ended.status).toBe('in_review'); expect(ended.outcome).toBe('converged'); expect(ended.artifacts).toHaveLength(5);
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(60_000); expect(f.tasks.require(f.book.taskId).runbookClock).toBeUndefined();
    expect(f.scheduled.size).toBe(0); await f.advance(86_400_000); expect(f.stopped).toHaveLength(0);
    expect(f.service.review(ended.id, { revision: ended.revision, artifactDigest: ended.artifactDigest!, decision: 'accept', note: 'Human accepted' }).status).toBe('done');
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(60_000); expect(f.tasks.require(f.book.taskId).dispatch).toBeUndefined();
  } finally { await f.close(); }
});

test('restart persists consumed runtime, excludes reconciled recovery wait and resumes only the remaining budget', async () => {
  const f = fixture(); try {
    const first = f.service.execute(f.book.id); await f.flush(); await f.advance(200_000); await f.finish(f.admitted[0]!);
    // Abrupt restart: the old service must not clear or replace the new owner's persisted clock.
    const restarted = f.open(); const recovered = restarted.require(f.book.id);
    expect(recovered.status).toBe('recovery'); expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(200_000);
    await f.finish(f.admitted[1]!); await first; await f.advance(500_000);
    const resumed = restarted.resume(recovered.id, recovered.revision); await f.flush(); expect(f.admitted).toHaveLength(3);
    await f.advance(100_000); expect((await resumed).reason).toBe('wall_clock_quota'); expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000);
    expect(f.admitted).toHaveLength(3); await restarted.close();
  } finally { await f.close(); }
});

test('restart charges an unclosed persisted clock conservatively and refuses admission when already exhausted', async () => {
  const f = fixture(); try {
    const first = f.service.execute(f.book.id); await f.flush(); await f.advance(300_000, false);
    const restarted = f.open(); const recovered = restarted.require(f.book.id);
    await f.finish(f.admitted[0]!); await first;
    expect(f.tasks.require(f.book.taskId).elapsedMs).toBe(300_000); expect(f.admitted).toHaveLength(1);
    expect((await restarted.resume(recovered.id, recovered.revision)).reason).toBe('wall_clock_quota'); expect(f.admitted).toHaveLength(1);
    await restarted.close();
  } finally { await f.close(); }
});
