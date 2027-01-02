import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { initializeKit, freezeExperiment, checkKit } from '../../../scripts/phase1a-validation-kit.js';

test('human kit is reviewable while incomplete and refuses freezing or overwriting human records', () => {
  const base = resolve('target/issue-33/kit-tests'); mkdirSync(base, { recursive: true }); const directory = mkdtempSync(join(base, 'pending-'));
  initializeKit(directory); expect(checkKit(directory).status).toBe('pending'); expect(() => freezeExperiment(directory)).toThrow('PRETRIAL_FIELDS_PENDING');
  const original = readFileSync(join(directory, 'experiment.json'), 'utf8');
  expect(() => initializeKit(directory)).toThrow('KIT_EXISTS'); expect(readFileSync(join(directory, 'experiment.json'), 'utf8')).toBe(original);
  const decision = JSON.parse(readFileSync(join(directory, 'decision.json'), 'utf8')); decision.status = 'continue';
  writeFileSync(join(directory, 'decision.json'), JSON.stringify(decision)); const result = checkKit(directory);
  expect(result.status).toBe('pending'); expect(result.missing).toContain('pretrial experiment seal required');
});

function completeKit(status: 'continue' | 'trim' = 'continue') {
  const base = resolve('target/issue-33/kit-tests'); mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(join(base, 'chronology-')); initializeKit(directory);
  const binding = Object.fromEntries(['sourceCommit', 'taskSetSha256', 'baselineSha', 'knowledgeSha256', 'factsSha256', 'pitfallsSha256', 'configSha256', 'qualitySha256'].map(key => [key, 'a'.repeat(64)]));
  const criteria = { continue: 'benefit', trim: 'scope', allowedOverhead: 'cost', confirmedAt: new Date(Date.now() - 120000).toISOString(), provenance: 'test fixture' };
  const experiment = JSON.parse(readFileSync(join(directory, 'experiment.json'), 'utf8'));
  Object.assign(experiment, { binding, criteria, taskSet: 'test', baseline: 'test', knowledgeSnapshot: 'test', factsSnapshot: 'test', pitfallsSnapshot: 'test', configuration: 'test', qualityCriterion: 'test', model: 'test', familiarity: 'test', plannedBlocks: 1 });
  writeFileSync(join(directory, 'experiment.json'), JSON.stringify(experiment));
  const seal = freezeExperiment(directory), sealedAt = Date.parse(seal.sealedAt), decidedAt = sealedAt + 20000;
  const summaries = ['T02', 'H4b'].map(kind => ({ kind, binding, records: (kind === 'T02' ? ['original', 'manual-same', 'vane'] : ['serial', 'copies-2', 'copies-3']).map(name => ({
    kind, track: 'real-authenticated', binding, recordedAt: new Date(sealedAt + 1000).toISOString(), [kind === 'T02' ? 'condition' : 'mode']: name,
    phases: [{ phase: 'run', startMs: 0, endMs: 10, elapsedMs: 10 }], totalElapsedMs: 10,
    human: { organizationMs: 0, dispatchMs: 0, approvalMs: 0, recoveryMs: 0, integrationMs: 0 }, humanIntervals: [], humanProvenance: 'test fixture',
    coldWarm: { fixture: 'test', application: 'test', osCache: 'test', vendorCache: 'test' }, qualityAccepted: true, qualityProvenance: 'test fixture', tasks: ['test'],
    treeAccountingComplete: true, treeAccountingEvidence: 'test fixture', observations: [{ valid: true }],
  })) }));
  const decision = { status, binding, criteria, user: { actor: 'fixture user', provenance: 'test fixture only', decidedAt: new Date(decidedAt).toISOString() }, riskDisposition: 'test fixture',
    evidence: summaries.map(summary => ({ kind: summary.kind, binding, path: `${summary.kind}.json`, sha256: '', recordedAt: new Date(sealedAt + 10000).toISOString(), complete: true, track: 'real-authenticated' })) };
  const check = () => {
    for (const [index, summary] of summaries.entries()) {
      const bytes = JSON.stringify(summary); writeFileSync(join(directory, `${summary.kind}.json`), bytes);
      decision.evidence[index]!.sha256 = createHash('sha256').update(bytes).digest('hex');
    }
    writeFileSync(join(directory, 'decision.json'), JSON.stringify(decision)); return checkKit(directory);
  };
  return { directory, seal, sealedAt, decidedAt, summaries, decision, check };
}

test.each(['continue', 'trim'] as const)('complete actual measurement chronology permits %s', status => {
  const kit = completeKit(status); expect(kit.check().status).toBe(status);
});

test.each(['T02', 'H4b'])('valid wrapper cannot mask %s actual records before seal or after decision', kind => {
  const kit = completeKit(), record = kit.summaries.find(summary => summary.kind === kind)!.records[0]!;
  expect(kit.check().status).toBe('continue');
  for (const time of [kit.sealedAt - 1000, kit.decidedAt + 1000]) {
    record.recordedAt = new Date(time).toISOString(); const result = kit.check();
    expect(result.status).toBe('pending'); expect(result.errors.join(' ')).toContain('actual record chronology');
  }
});

test.each(['', 'unparseable'])('missing actual recordedAt remains pending: %s', recordedAt => {
  const kit = completeKit(); kit.summaries[0]!.records[0]!.recordedAt = recordedAt; expect(kit.check().status).toBe('pending');
});

test('criteria, seal and user times must bound the actual measurements', () => {
  const kit = completeKit(); kit.decision.criteria.confirmedAt = new Date(kit.sealedAt + 500).toISOString();
  const experiment = JSON.parse(readFileSync(join(kit.directory, 'experiment.json'), 'utf8')); experiment.criteria = kit.decision.criteria;
  const bytes = JSON.stringify(experiment); writeFileSync(join(kit.directory, 'experiment.json'), bytes);
  writeFileSync(join(kit.directory, 'experiment-seal.json'), JSON.stringify({ ...kit.seal, experimentSha256: createHash('sha256').update(bytes).digest('hex') }));
  expect(kit.check().status).toBe('pending');
  for (const field of ['sealedAt', 'decidedAt'] as const) {
    if (field === 'sealedAt') writeFileSync(join(kit.directory, 'experiment-seal.json'), JSON.stringify({ ...kit.seal, sealedAt: 'unknown' }));
    else kit.decision.user.decidedAt = 'unknown';
    expect(kit.check().status).toBe('pending');
  }
});
