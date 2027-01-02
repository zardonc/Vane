import type { ExecutionIdentity } from '@vane/agent-gateway';

/** Public evidence boundary: missing observations never imply zero or acceptance. */
export function summarizeCosts(costs: Record<string, number | null>) {
  const missing: string[] = []; let measuredMs = 0;
  for (const [name, value] of Object.entries(costs)) {
    if (value === null) missing.push(name);
    else if (!Number.isFinite(value) || value < 0) throw new Error('INVALID_COST');
    else measuredMs += value;
  }
  return { measuredMs, totalMs: missing.length ? null : measuredMs, missing };
}
const object = (input: unknown): Record<string, unknown> => input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
const text = (input: unknown): input is string => typeof input === 'string' && input.trim().length > 0;
const time = (input: unknown) => text(input) && Number.isFinite(Date.parse(input)) ? Date.parse(input) : NaN;
const bindingKeys = ['sourceCommit', 'taskSetSha256', 'baselineSha', 'knowledgeSha256', 'factsSha256', 'pitfallsSha256', 'configSha256', 'qualitySha256'] as const;
export function validBinding(input: unknown): boolean {
  const value = object(input);
  return bindingKeys.every(key => typeof value[key] === 'string' && (key === 'sourceCommit' || key === 'baselineSha' ? /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/ : /^[a-f0-9]{64}$/).test(value[key] as string));
}
export function validateDecision(input: unknown) {
  const value = object(input), criteria = object(value.criteria), user = object(value.user), reasons: string[] = [];
  if (!['continue', 'trim', 'pending'].includes(String(value.status))) reasons.push('invalid decision');
  if (!validBinding(value.binding)) reasons.push('missing evidence versions');
  if (!['continue', 'trim', 'allowedOverhead', 'provenance'].every(key => text(criteria[key])) || !Number.isFinite(time(criteria.confirmedAt))) reasons.push('criteria not preconfirmed');
  if (!['actor', 'provenance'].every(key => text(user[key])) || !Number.isFinite(time(user.decidedAt))) reasons.push('missing user decision provenance');
  if (value.status !== 'pending' && !text(value.riskDisposition)) reasons.push('missing scope/risk disposition');
  const evidence = Array.isArray(value.evidence) ? value.evidence.map(object) : [];
  for (const kind of ['T02', 'H4b']) {
    const records = evidence.filter(record => record.kind === kind);
    if (records.length !== 1) { reasons.push(`missing unique ${kind} evidence`); continue; }
    const record = records[0]!;
    if (record.track !== 'real-authenticated' || record.complete !== true || !text(record.path) || !/^[a-f0-9]{64}$/.test(String(record.sha256))) reasons.push(`${kind} incomplete real evidence`);
    if (!validBinding(record.binding) || bindingKeys.some(key => object(record.binding)[key] !== object(value.binding)[key])) reasons.push(`${kind} version mismatch`);
    if (!(time(criteria.confirmedAt) <= time(record.recordedAt) && time(record.recordedAt) <= time(user.decidedAt))) reasons.push(`${kind} criteria/decision chronology missing`);
  }
  return { status: reasons.length || value.status === 'pending' ? 'pending' : String(value.status), reasons };
}

export interface ProcessIdentity { pid: number; birth: string }
export interface OwnedProcessIdentity { execution: ExecutionIdentity; process: ProcessIdentity }
/** Retirement belongs to one execution and native birth, never to a reusable PID. */
export function activeOwnedProcesses(current: readonly OwnedProcessIdentity[], retired: readonly OwnedProcessIdentity[]) {
  const key = (value: OwnedProcessIdentity) => JSON.stringify([value.execution.workspaceId, value.execution.ownerIncarnation, value.execution.runId,
    value.execution.runEpoch, value.execution.expectedTurnId, value.execution.requirementRevision, value.process.pid, value.process.birth]);
  const stopped = new Set(retired.map(key));
  return [...new Map(current.filter(value => !stopped.has(key(value))).map(value => [key(value), value])).values()];
}
export interface ProcessObservation extends ProcessIdentity {
  parentPid: number; cpuMs: number | null; privateBytes: number | null; residentBytes: number | null;
}
export function accountTrees(rows: ProcessObservation[], appRoots: ProcessIdentity[], agentRoots: ProcessIdentity[], coverageComplete: boolean) {
  const reasons: string[] = [], byPid = new Map<number, ProcessObservation>();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.pid) || row.pid < 1 || !text(row.birth) || byPid.has(row.pid)) reasons.push('duplicate/invalid process identity');
    byPid.set(row.pid, row);
  }
  const select = (roots: ProcessIdentity[]) => {
    const selected = new Set<number>();
    for (const root of roots) { const row = byPid.get(root.pid); if (!row || row.birth !== root.birth) reasons.push('missing/reused root'); else selected.add(root.pid); }
    let changed = true;
    while (changed) { changed = false; for (const row of rows) if (selected.has(row.parentPid) && !selected.has(row.pid)) {
      const parent = byPid.get(row.parentPid)!;
      if (Number.isFinite(time(row.birth)) && Number.isFinite(time(parent.birth)) && time(row.birth) < time(parent.birth)) { reasons.push('parent PID reused'); continue; }
      selected.add(row.pid); changed = true;
    } }
    return selected;
  };
  const agents = select(agentRoots), apps = select(appRoots);
  for (const root of appRoots) if (agents.has(root.pid)) reasons.push('overlapping ownership roots');
  for (const pid of agents) apps.delete(pid);
  if (!coverageComplete) reasons.push('descendant coverage incomplete');
  const totals = (pids: Set<number>) => {
    const sum = (key: 'cpuMs' | 'privateBytes' | 'residentBytes') => {
      const values = [...pids].map(pid => byPid.get(pid)![key]);
      return values.some(value => value === null || !Number.isFinite(value) || value < 0) || reasons.length ? null : values.reduce<number>((total, value) => total + value!, 0);
    };
    return { pids: [...pids].sort((a, b) => a - b), identities: [...pids].map(pid => ({ pid, birth: byPid.get(pid)!.birth })), cpuMs: sum('cpuMs'), privateBytes: sum('privateBytes'), residentBytes: sum('residentBytes') };
  };
  const app = totals(apps), agent = totals(agents);
  if ([app.cpuMs, app.privateBytes, app.residentBytes, agent.cpuMs, agent.privateBytes, agent.residentBytes].some(value => value === null)) reasons.push('metrics incomplete');
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)], app, agent };
}

/** All permutations, rotating by block. Six blocks fully balance three conditions. */
export function counterbalancedOrder<T>(conditions: T[], block: number): T[] {
  if (!conditions.length || new Set(conditions).size !== conditions.length || !Number.isSafeInteger(block) || block < 0) throw new Error('INVALID_ORDER');
  const permutations = (items: T[]): T[][] => items.length === 1 ? [items] : items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(tail => [item, ...tail]));
  const orders = permutations(conditions);
  return orders[block % orders.length]!;
}

export function validateMeasurement(input: unknown) {
  const record = object(input), errors: string[] = [], missing: string[] = [];
  if (!['T02', 'H4b'].includes(String(record.kind))) errors.push('invalid kind');
  if (!['synthetic-owned', 'replay', 'real-authenticated'].includes(String(record.track))) errors.push('invalid track');
  if (!validBinding(record.binding)) missing.push('version binding');
  const phases = Array.isArray(record.phases) ? record.phases.map(object) : [];
  if (!phases.length || phases.some(phase => !text(phase.phase) || !['startMs', 'endMs', 'elapsedMs'].every(key => typeof phase[key] === 'number' && Number.isFinite(phase[key]) && (phase[key] as number) >= 0) || (phase.endMs as number) < (phase.startMs as number) || Math.abs((phase.endMs as number) - (phase.startMs as number) - (phase.elapsedMs as number)) > .01)) errors.push('invalid phase observations');
  for (const name of ['organizationMs', 'dispatchMs', 'approvalMs', 'recoveryMs', 'integrationMs']) {
    const value = object(record.human)[name];
    if (value === null || value === undefined) missing.push(`human.${name}`);
    else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) errors.push(`invalid human.${name}`);
  }
  if (!['fixture', 'application', 'osCache', 'vendorCache'].every(key => text(object(record.coldWarm)[key]))) missing.push('cold/warm scope');
  if (!text(record.humanProvenance) || !Array.isArray(record.humanIntervals)) missing.push('human stopwatch provenance');
  if (record.track !== 'real-authenticated') missing.push('real authenticated Agent evidence');
  if (record.qualityAccepted !== true || !text(record.qualityProvenance)) missing.push('human quality acceptance');
  if (record.kind === 'H4b' && (record.treeAccountingComplete !== true || !Array.isArray(record.observations) || !record.observations.length || record.observations.some(sample => object(sample).valid !== true) || !text(record.treeAccountingEvidence))) missing.push('complete process tree accounting');
  if (!Array.isArray(record.tasks) || !record.tasks.length) missing.push('observed task workload');
  if (typeof record.totalElapsedMs !== 'number' || !Number.isFinite(record.totalElapsedMs) || record.totalElapsedMs < 0) missing.push('observed elapsed');
  if (!Number.isFinite(time(record.recordedAt))) missing.push('recorded time');
  return { valid: errors.length === 0, complete: errors.length === 0 && missing.length === 0, errors, missing };
}
export function observedPercentiles(samples: { group: string; value: number }[]) {
  const groups = new Map<string, number[]>();
  for (const sample of samples) {
    if (!text(sample.group) || !Number.isFinite(sample.value) || sample.value < 0) throw new Error('INVALID_SAMPLE');
    const values = groups.get(sample.group) ?? []; values.push(sample.value); groups.set(sample.group, values);
  }
  return [...groups].map(([group, values]) => { values.sort((a, b) => a - b); const at = (p: number) => values[Math.ceil(values.length * p) - 1]!; return { group, n: values.length, p50: at(.5), p95: at(.95) }; });
}
