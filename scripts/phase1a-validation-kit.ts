import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { validateDecision, validateMeasurement, validBinding } from '../apps/daemon/src/measurement-records.js';

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const parse = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
export function initializeKit(directory: string) {
  const output = resolve(directory); if (!output.startsWith(resolve('target/issue-33') + sep)) throw new Error('TASK_OUTPUT_REQUIRED');
  mkdirSync(output, { recursive: true });
  if (['experiment', 'decision', 'T02', 'H4b', 'version'].some(name => existsSync(join(output, `${name}.json`)))) throw new Error('KIT_EXISTS');
  for (const name of ['experiment', 'decision']) {
    const path = join(output, `${name}.json`); if (existsSync(path)) throw new Error('KIT_EXISTS');
    writeFileSync(path, readFileSync(`docs/evidence/issue-33/${name}.template.json`));
  }
  for (const kind of ['T02', 'H4b']) writeFileSync(join(output, `${kind}.json`), JSON.stringify({ schema: 1, kind, binding: null, records: [], complete: false, decision: 'pending' }, null, 2));
  writeFileSync(join(output, 'version.json'), JSON.stringify({ sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
    node: process.version, platform: process.platform, architecture: process.arch, git: execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).trim(),
    lockfileSha256: sha256(readFileSync('pnpm-lock.yaml')), configSha256: sha256(readFileSync('vitest.config.ts')), nativeBinarySha256: existsSync(resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp')) ? sha256(readFileSync(resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp'))) : null,
    realPlatformModelVm: 'unverified', generatedAt: new Date().toISOString() }, null, 2));
  return { output, status: 'pending' };
}
export function freezeExperiment(directory: string) {
  const experiment = parse(join(directory, 'experiment.json')), criteria = experiment.criteria as Record<string, unknown> | null;
  if (!validBinding(experiment.binding) || !['taskSet', 'baseline', 'knowledgeSnapshot', 'factsSnapshot', 'pitfallsSnapshot', 'configuration', 'qualityCriterion', 'model', 'familiarity', 'plannedBlocks'].every(key => experiment[key] !== null && experiment[key] !== undefined)
    || !criteria || !['continue', 'trim', 'allowedOverhead', 'confirmedAt', 'provenance'].every(key => typeof criteria[key] === 'string' && (criteria[key] as string).trim()) || !Number.isFinite(Date.parse(String(criteria.confirmedAt))) || Date.parse(String(criteria.confirmedAt)) > Date.now()) throw new Error('PRETRIAL_FIELDS_PENDING');
  const path = join(directory, 'experiment-seal.json'); if (existsSync(path)) throw new Error('EXPERIMENT_ALREADY_SEALED');
  const seal = { experimentSha256: sha256(readFileSync(join(directory, 'experiment.json'))), binding: experiment.binding, sealedAt: new Date().toISOString() };
  writeFileSync(path, JSON.stringify(seal, null, 2)); return seal;
}
export function checkKit(directory: string) {
  const output = realpathSync(directory), decision = parse(join(output, 'decision.json')), errors: string[] = [], missing: string[] = [];
  const evidence = Array.isArray(decision.evidence) ? decision.evidence as Record<string, unknown>[] : [];
  const resolved: Record<string, unknown>[] = evidence.map(ref => {
    try {
      if (typeof ref.path !== 'string') throw new Error('missing evidence path');
      const path = realpathSync(resolve(output, ref.path)); if (!path.startsWith(output + sep)) throw new Error('evidence outside kit');
      const summary = parse(path), records = Array.isArray(summary.records) ? summary.records as Record<string, unknown>[] : [];
      const names = ref.kind === 'T02' ? ['original', 'manual-same', 'vane'] : ['serial', 'copies-2', 'copies-3'], field = ref.kind === 'T02' ? 'condition' : 'mode';
      let complete = names.every(name => records.some(record => record[field] === name));
      for (const record of records) {
        const validation = validateMeasurement(record); complete &&= validation.complete;
        errors.push(...validation.errors.map(error => `${ref.kind}: ${error}`)); missing.push(...validation.missing.map(item => `${ref.kind}: ${item}`));
        if (JSON.stringify(record.binding) !== JSON.stringify(summary.binding) || record.kind !== ref.kind) { complete = false; errors.push(`${ref.kind}: inconsistent record versions/kind`); }
      }
      if (!complete) missing.push(`${ref.kind}: complete real comparison required`);
      const actualHash = sha256(readFileSync(path)); if (ref.sha256 !== actualHash) { complete = false; missing.push(`${ref.kind}: evidence digest pending/mismatch`); }
      return { ...ref, binding: summary.binding, complete, track: 'real-authenticated', actualRecordedAt: records.map(record => record.recordedAt) };
    } catch (error) { errors.push(error instanceof Error ? error.message : 'invalid evidence'); return { ...ref, complete: false }; }
  });
  const sealPath = join(output, 'experiment-seal.json');
  if (!existsSync(sealPath)) missing.push('pretrial experiment seal required');
  else {
    const seal = parse(sealPath), experiment = parse(join(output, 'experiment.json'));
    if (seal.experimentSha256 !== sha256(readFileSync(join(output, 'experiment.json'))) || JSON.stringify(seal.binding) !== JSON.stringify(decision.binding) || JSON.stringify(experiment.criteria) !== JSON.stringify(decision.criteria)) errors.push('sealed experiment/decision changed');
    const time = (value: unknown) => typeof value === 'string' ? Date.parse(value) : NaN;
    const criteriaTime = time((experiment.criteria as Record<string, unknown> | undefined)?.confirmedAt), sealTime = time(seal.sealedAt), decisionTime = time((decision.user as Record<string, unknown> | undefined)?.decidedAt);
    if (!(criteriaTime <= sealTime && sealTime <= decisionTime)) errors.push('criteria/seal/decision chronology missing');
    for (const ref of resolved) {
      const refTime = time(ref.recordedAt); if (!(sealTime <= refTime)) errors.push('evidence predates experiment seal');
      const actualTimes = Array.isArray(ref.actualRecordedAt) ? ref.actualRecordedAt : [];
      if (!actualTimes.length || actualTimes.some(value => !(criteriaTime <= time(value) && sealTime <= time(value) && time(value) <= decisionTime))) errors.push(`${ref.kind}: actual record chronology missing or outside sealed trial/decision`);
    }
  }
  const gate = validateDecision({ ...decision, evidence: resolved });
  const result = { status: errors.length || missing.length ? 'pending' : gate.status, errors, missing: [...new Set([...missing, ...gate.reasons])], issuesRemainOpen: [26, 33, 17], checkedAt: new Date().toISOString() };
  writeFileSync(join(output, 'validation.json'), JSON.stringify(result, null, 2)); return result;
}
