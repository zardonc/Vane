import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore, RunnerRegistry } from '../src/index.js';

test('runtime ledger reopens projects and Task bindings with the required durability settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vane-runtime-'));
  try {
    const path = join(dir, 'runtime', 'workspace.db');
    const store = new RuntimeStore(path);
    store.putProject({ id: 'p', name: 'Example', cwd: dir });
    store.putTask({ id: 'a', projectId: 'p', kind: 'general', cwd: dir });
    expect(store.diagnostics()).toEqual({ tables: ['attention_items', 'driver_audit', 'projects', 'runners', 'runs', 'schedules', 'sessions', 'task_edges', 'tasks', 'workspaces'], journalMode: 'wal', synchronous: 2, busyTimeout: 5000, foreignKeys: 1,
      fullfsync: process.platform === 'darwin' ? 1 : 0 });
    store.close();
    const reopened = new RuntimeStore(path);
    try {
      expect(reopened.getTask('a')).toEqual({ id: 'a', projectId: 'p', kind: 'general', cwd: dir });
      expect(reopened.getProject('p')?.name).toBe('Example');
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('supporting schedules, attention items, and dependency edges persist without running a Task engine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vane-supporting-ledger-'));
  const path = join(dir, 'workspace.db');
  let store = new RuntimeStore(path);
  try {
    store.putProject({ id: 'p', name: 'Test', cwd: dir });
    for (const id of ['a', 'b']) store.putTask({ id, projectId: 'p', kind: 'general', cwd: dir });
    store.addTaskEdge('b', 'a');
    store.putSchedule({ id: 'schedule', taskId: 'a', data: { note: 'future scheduling metadata' } });
    store.putAttentionItem({ id: 'attention', taskId: 'a', data: { note: 'caller-owned metadata' } });
    expect(() => store.putTask({ id: 'orphan', projectId: 'missing', kind: 'general', cwd: dir })).toThrow();
    store.close(); store = new RuntimeStore(path);
    expect(store.listTaskEdges()).toEqual([{ taskId: 'b', dependsOn: 'a' }]);
    expect(store.getSchedule('schedule')).toMatchObject({ taskId: 'a', data: { note: 'future scheduling metadata' } });
    expect(store.getAttentionItem('attention')).toMatchObject({ taskId: 'a', data: { note: 'caller-owned metadata' } });
    expect(store.getTask('orphan')).toBeUndefined();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Runner configuration CRUD preserves policy defaults across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vane-runner-'));
  const path = join(dir, 'workspace.db');
  let store = new RuntimeStore(path);
  try {
    const registry = new RunnerRegistry(store);
    registry.create({ id: 'r', name: 'Replay', driverType: 'replay', contextPolicy: { contextWindowTokens: 1000 } });
    expect(registry.get('r')).toMatchObject({ maxConcurrency: 1, holdsSlotWhileWaitingHuman: true, contextPolicy: { rotationThresholdRatio: 0.7, maxSessionTurns: 20 } });
    registry.update('r', { maxConcurrency: 2, holdsSlotWhileWaitingHuman: false });
    store.close();
    store = new RuntimeStore(path);
    const reopened = new RunnerRegistry(store);
    expect(reopened.list()).toMatchObject([{ id: 'r', maxConcurrency: 2, holdsSlotWhileWaitingHuman: false }]);
    expect(reopened.slots('r')).toEqual({ used: 0, max: 2, available: 2 });
    expect(() => reopened.update('r', { maxConcurrency: 0 })).toThrow('invalid_runner');
    reopened.remove('r');
    expect(reopened.get('r')).toBeUndefined();
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
