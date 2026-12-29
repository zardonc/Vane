import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProposalService, RunnerRegistry, RuntimeStore } from '../src/index.js';

const identity = {workspaceId: 'w', ownerIncarnation: 'o', runId: 'r', runEpoch: 1, expectedTurnId: 't', requirementRevision: 1};
const original = '---\ntype: Rule\nx_vane:\n  layer: L2\n---\nOriginal advice\n';
const changed = original.replace('Original advice', 'Reviewed advice');
function fixture(recovery = false) {
  const root = mkdtempSync(join(tmpdir(), 'vane-proposal-review-')), pack = join(root, 'pack');
  mkdirSync(pack); writeFileSync(join(pack, 'rule.md'), original);
  const store = new RuntimeStore(join(root, 'db'));
  store.putProject({id: 'p', name: 'P', cwd: root});
  store.putTask({id: 'task', projectId: 'p', kind: 'general', cwd: root});
  new RunnerRegistry(store).create({id: 'runner', name: 'Replay', driverType: 'replay', contextPolicy: {contextWindowTokens: 1000}});
  store.putRun({id: 'r', taskId: 'task', runnerId: 'runner', status: 'completed', holdsSlot: false, identity});
  let indexed = 0;
  const service = new ProposalService(store, join(root, 'artifacts'), () => ({directory: pack}),
    async () => ({release: async () => {}, onLost: () => {}}),
    async () => { if (++indexed === 1 && recovery) throw new Error('INDEX_UNAVAILABLE'); }, () => {});
  const propose = (content = changed, path = 'rule.md') => service.propose({projectId: 'p', taskId: 'task', identity,
    packId: 'project', path, content, appliesTo: [], evidence: ['Reviewed source']});
  return {root, pack, store, service, propose, indexed: () => indexed, close() {store.close(); rmSync(root, {recursive: true, force: true});}};
}

test.each([false, true])('approval retries compare semantic fields during recovery=%s', async recovery => {
  const f = fixture(recovery);
  try {
    const proposal = f.propose(), approval = {identity, artifactDigest: proposal.artifactDigest,
      targetDigest: proposal.targetDigest, approvalRequestId: 'same-request'};
    expect((await f.service.approve(proposal.id, approval)).status).toBe(recovery ? 'not_effective' : 'effective');
    const reordered = {approvalRequestId: approval.approvalRequestId, targetDigest: approval.targetDigest,
      artifactDigest: approval.artifactDigest, identity: {requirementRevision: 1, expectedTurnId: 't', runEpoch: 1,
        runId: 'r', ownerIncarnation: 'o', workspaceId: 'w'}};
    expect((await f.service.approve(proposal.id, reordered)).status).toBe('effective');
    expect(readFileSync(join(f.pack, 'rule.md'), 'utf8')).toBe(changed);
    expect(f.indexed()).toBe(recovery ? 2 : 1);
    const other = f.propose(changed, 'other.md');
    await expect(f.service.approve(other.id, {...approval, artifactDigest: other.artifactDigest, targetDigest: other.targetDigest})).rejects.toThrow('APPROVAL_ID_REUSED');
  } finally { f.close(); }
});

test.each(['', 'type: ""\n', 'type: "   "\n', 'type: 42\n'])('invalid knowledge type cannot replace a valid file: %s', field => {
  const f = fixture();
  try {
    const invalid = changed.replace('type: Rule\n', field);
    expect(() => f.propose(invalid)).toThrow('INVALID_KNOWLEDGE_DOCUMENT');
    expect(readFileSync(join(f.pack, 'rule.md'), 'utf8')).toBe(original);
    expect(f.service.list('p')).toHaveLength(0);
  } finally { f.close(); }
});

test('a historical invalid knowledge proposal is rejected again before target replacement', async () => {
  const f = fixture();
  try {
    const valid = f.propose(), content = changed.replace('type: Rule\n', '');
    // Seed the historical serialized artifact format accepted before key validation.
    const proposal = {...valid, content, diff: {...valid.diff, after: content}, artifactDigest: createHash('sha256').update(JSON.stringify([
      valid.identity, valid.rootIdentity, valid.packId, valid.path, content, valid.appliesTo, valid.evidence, valid.targetDigest,
    ])).digest('hex')};
    writeFileSync(valid.artifactPath, content);
    f.store.putAttentionItem({id: `proposal:${valid.id}`, taskId: 'task', data: {kind: 'knowledge_proposal', proposal}});
    await expect(f.service.approve(valid.id, {identity, artifactDigest: proposal.artifactDigest,
      targetDigest: proposal.targetDigest, approvalRequestId: 'historical'})).rejects.toThrow('INVALID_KNOWLEDGE_DOCUMENT');
    expect(readFileSync(join(f.pack, 'rule.md'), 'utf8')).toBe(original);
    expect(f.indexed()).toBe(0);
  } finally { f.close(); }
});

test('nonempty custom knowledge types remain legal', () => {
  const f = fixture();
  try { expect(f.propose(changed.replace('type: Rule', 'type: CustomKnowledge')).status).toBe('proposed'); }
  finally { f.close(); }
});

test.each(['index.md', 'log.md'])('non-concept Markdown paths cannot become approved knowledge: %s', path => {
  const f = fixture();
  try {
    expect(() => f.propose(changed, path)).toThrow('INVALID_KNOWLEDGE_DOCUMENT');
    expect(readFileSync(join(f.pack, 'rule.md'), 'utf8')).toBe(original);
    expect(f.service.list('p')).toHaveLength(0);
  } finally { f.close(); }
});
