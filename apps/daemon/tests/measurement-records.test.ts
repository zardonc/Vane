import { expect, test } from 'vitest';
import { summarizeCosts, validateDecision, accountTrees, counterbalancedOrder, validateMeasurement, observedPercentiles, activeOwnedProcesses } from '../src/measurement-records.js';

test('unknown human costs cannot become zero total or a Phase1A decision', () => {
  expect(summarizeCosts({ preparation: 12, run: 30, humanIntegration: null })).toEqual({ measuredMs: 42, totalMs: null, missing: ['humanIntegration'] });
  expect(() => summarizeCosts({ run: -1 })).toThrow('INVALID_COST');
  expect(validateDecision({ status: 'continue' }).status).toBe('pending');
});

test('owned tree accounting excludes external descendants, rejects PID reuse and never turns missing metrics into zero', () => {
  const app = { pid: 10, birth: 'app' }, agent = { pid: 20, birth: 'agent' };
  const rows = [{ ...app, parentPid: 1, cpuMs: 5, privateBytes: 100, residentBytes: 80 }, { ...agent, parentPid: 10, cpuMs: 7, privateBytes: 200, residentBytes: 90 }, { pid: 21, birth: 'child', parentPid: 20, cpuMs: 3, privateBytes: 50, residentBytes: 40 }];
  const result = accountTrees(rows, [app], [agent], true);
  expect(result.app.pids).toEqual([10]); expect(result.agent.pids).toEqual([20, 21]);
  expect(result.app.cpuMs).toBe(5); expect(result.agent.cpuMs).toBe(10); expect(result.valid).toBe(true);
  expect(accountTrees(rows, [app], [app], true).valid).toBe(false);
  expect(accountTrees(rows, [app], [{ ...agent, birth: 'old' }], true).valid).toBe(false);
  expect(accountTrees([{ ...app, parentPid: 1, cpuMs: null, privateBytes: null, residentBytes: null }], [app], [], false).app.cpuMs).toBeNull();
  expect(accountTrees([...rows, { ...rows[0]!, parentPid: 21 }], [app], [agent], true).valid).toBe(false);
  expect(accountTrees([{ ...rows[0]!, birth: '2026-12-30T12:00:00Z' }, { ...rows[1]!, birth: '2026-12-30T11:00:00Z' }], [{ pid: 10, birth: '2026-12-30T12:00:00Z' }], [], true).valid).toBe(false);
});

test('six crossover blocks balance condition position and distinguish fixture warm scope', () => {
  const orders = Array.from({ length: 6 }, (_, i) => counterbalancedOrder(['original', 'manual-same', 'vane'], i));
  expect(orders).toHaveLength(6); expect(new Set(orders.map(order => order.join('/'))).size).toBe(6);
  for (const condition of ['original', 'manual-same', 'vane']) for (const position of [0, 1, 2]) expect(orders.filter(order => order[position] === condition)).toHaveLength(2);
});

test('retired execution and native birth never exclude a reused PID or double count its new Agent tree', () => {
  const execution = { workspaceId: 'one', ownerIncarnation: 'owner', runId: 'run-one', runEpoch: 1, expectedTurnId: 'turn-one', requirementRevision: 1 };
  const old = { execution, process: { pid: 20, birth: '2026-12-30T10:00:01Z' } };
  const current = { execution: { ...execution, workspaceId: 'two', runId: 'run-two' }, process: { pid: 20, birth: '2026-12-30T10:00:02Z' } };
  const active = activeOwnedProcesses([old, current, current], [old]);
  expect(active).toEqual([current]);
  const reborn = { ...old, process: { ...old.process, birth: current.process.birth } };
  expect(activeOwnedProcesses([reborn], [old])).toEqual([reborn]);
  const otherPid = { ...old, process: { ...old.process, pid: 22 } };
  expect(activeOwnedProcesses([otherPid], [old])).toEqual([otherPid]);
  const app = { pid: 10, birth: '2026-12-30T10:00:00Z' };
  const rows = [{ ...app, parentPid: 1, cpuMs: 5, privateBytes: 100, residentBytes: 80 },
    { ...current.process, parentPid: 10, cpuMs: 7, privateBytes: 200, residentBytes: 90 },
    { pid: 21, birth: '2026-12-30T10:00:03Z', parentPid: 20, cpuMs: 3, privateBytes: 50, residentBytes: 40 }];
  const accounted = accountTrees(rows, [app], active.map(value => value.process), true);
  expect(accounted.valid).toBe(true); expect(accounted.app.pids).toEqual([10]);
  expect(accounted.agent.pids).toEqual([20, 21]); expect(accounted.agent.cpuMs).toBe(10);
  for (const [key, value] of [['workspaceId', 'other'], ['ownerIncarnation', 'other'], ['runId', 'other'], ['runEpoch', 2], ['expectedTurnId', 'other'], ['requirementRevision', 2]] as const) {
    const retry = { ...old, execution: { ...execution, [key]: value } };
    expect(activeOwnedProcesses([retry], [old])).toEqual([retry]);
  }
  const unknown = { ...current, process: { ...current.process, birth: 'unobserved' } };
  const incomplete = accountTrees(rows, [app], activeOwnedProcesses([unknown], [old]).map(value => value.process), true);
  expect(incomplete.valid).toBe(false); expect(incomplete.agent.cpuMs).toBeNull(); expect(incomplete.app.privateBytes).toBeNull();
});

test('measurement records require actual finite phases and pending costs; observed percentiles disclose comparable samples', () => {
  expect(validateMeasurement({ kind: 'H4b', track: 'synthetic-owned', human: {} }).complete).toBe(false);
  expect(validateMeasurement({ phases: [{ phase: 'run', startMs: 12, endMs: 4, elapsedMs: -8 }] }).errors).toContain('invalid phase observations');
  expect(observedPercentiles([{ group: 'cold/serial', value: 10 }, { group: 'cold/serial', value: 30 }, { group: 'warm/serial', value: 80 }])).toEqual([
    { group: 'cold/serial', n: 2, p50: 10, p95: 30 }, { group: 'warm/serial', n: 1, p50: 80, p95: 80 },
  ]);
  expect(() => observedPercentiles([{ group: 'x', value: NaN }])).toThrow('INVALID_SAMPLE');
});

test('a continue record requires preconfirmed criteria, real evidence and matching version provenance', () => {
  const binding = { sourceCommit: 'a'.repeat(64), taskSetSha256: 'b'.repeat(64), baselineSha: 'c'.repeat(40), knowledgeSha256: 'd'.repeat(64), factsSha256: 'e'.repeat(64), pitfallsSha256: 'f'.repeat(64), configSha256: '1'.repeat(64), qualitySha256: '2'.repeat(64) };
  const record = { status: 'continue', binding, riskDisposition: 'user reviewed current scope and deferred risks', criteria: { continue: 'user fixed continue criterion', trim: 'user fixed trim criterion', allowedOverhead: 'user fixed allowance', confirmedAt: '2026-12-30T10:00:00Z', provenance: 'user://pretrial/1' },
    user: { actor: 'owner', decidedAt: '2026-12-30T12:00:00Z', provenance: 'user://decision/2' },
    evidence: ['T02', 'H4b'].map(kind => ({ kind, binding, path: `${kind}.json`, sha256: '3'.repeat(64), track: 'real-authenticated', complete: true, recordedAt: '2026-12-30T11:00:00Z' })) };
  expect(validateDecision(record).status).toBe('continue');
  expect(validateDecision({ ...record, evidence: record.evidence.map(e => ({ ...e, track: 'synthetic-owned' })) }).status).toBe('pending');
  expect(validateDecision({ ...record, criteria: { ...record.criteria, allowedOverhead: null } }).status).toBe('pending');
  expect(validateDecision({ ...record, evidence: record.evidence.map(e => ({ ...e, binding: { ...binding, qualitySha256: '9'.repeat(64) } })) }).status).toBe('pending');
  expect(validateDecision({ ...record, user: { ...record.user, provenance: null } }).status).toBe('pending');
  expect(validateDecision({ ...record, criteria: { ...record.criteria, confirmedAt: '2026-12-30T11:30:00Z' } }).status).toBe('pending');
});
