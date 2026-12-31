import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';

const output = resolve('target/issue-33'), standard = join(output, 'standard'), receiptPath = join(output, 'receipt.json'); mkdirSync(output, { recursive: true });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = () => { const root = join(output, 'runs'); return existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => join(root, item.name, 'measurement.json')).filter(existsSync) : []; };
const runStandard = async seal => {
  const code = await new Promise(done => { const child = spawn(process.execPath, ['scripts/collect-phase1a-evidence.mjs', ...(seal ? ['--seal'] : [])], { windowsHide: true, stdio: 'inherit', env: { ...process.env, VANE_EVIDENCE_OUTPUT_DIR: standard } }); child.once('error', () => done(-1)); child.once('close', done); });
  if (code !== 0) process.exitCode = code ?? 1;
  return code;
};
function summarize(path) {
  const record = JSON.parse(readFileSync(path, 'utf8')), observations = record.observations ?? [], valid = observations.filter(sample => sample.valid === true);
  const max = values => values.length ? Math.max(...values) : null;
  const metric = (group, key) => max(valid.map(sample => sample[group]?.[key]).filter(value => typeof value === 'number'));
  return { path, sha256: sha256(readFileSync(path)), kind: record.kind, mode: record.mode ?? record.condition, outcome: record.outcome, track: record.track, binding: record.binding,
    elapsedMs: record.totalElapsedMs, diskBytes: record.diskBytes ?? null, diskByteSemantics: record.diskByteSemantics ?? null, successes: record.tasks.filter(task => task.verified === true || task.state === 'done').length, attempts: record.phases.filter(phase => phase.phase === 'dispatch').length, recoverySteps: record.tasks.every(task => typeof task.recoverySteps === 'number') ? record.tasks.reduce((sum, task) => sum + task.recoverySteps, 0) : null, human: record.human,
    observedSnapshots: observations.length, validSnapshots: valid.length, observedPeakAppPrivateBytes: metric('app', 'privateBytes'), observedPeakAppResidentBytes: metric('app', 'residentBytes'), observedPeakAgentPrivateBytes: metric('agent', 'privateBytes'), observedPeakAgentResidentBytes: metric('agent', 'residentBytes'),
    appCpuMsAtLatestValidSnapshot: valid.at(-1)?.app?.cpuMs ?? null, agentCpuMsAtLatestActiveValidSnapshot: valid.filter(sample => sample.agent?.pids?.length).at(-1)?.agent?.cpuMs ?? null,
    fullLifetimeTreeCpuAndMemory: null, treeCoverage: 'unknown between snapshots; embedded workbench shared process/desktop absent; short-lived native/CLI/proxy may be missed', cleanupConfirmed: record.cleanupConfirmed, cleanupError: record.cleanupError ?? null,
    thirdCopyWaiting: record.thirdCopyWaiting ?? null, maxRunning: record.maxRunning ?? null, coldWarm: record.coldWarm, decision: 'pending' };
}
if (process.argv.includes('--seal')) {
  if (await runStandard(true) !== 0) throw new Error('STANDARD_SEAL_FAILED');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')), current = JSON.parse(readFileSync(join(standard, 'receipt.json'), 'utf8'));
  for (const run of receipt.runs) if (sha256(readFileSync(run.path)) !== run.sha256) throw new Error('MEASUREMENT_CHANGED_SINCE_CHECKS');
  for (const run of receipt.runs) {
    const record = JSON.parse(readFileSync(run.path, 'utf8'));
    record.sourceProvenance = { executedAtCommit: record.binding.sourceCommit, testedSourceManifestSha256: current.sourceBefore.manifestSha256, sealedSourceManifestSha256: current.sealedSource.manifestSha256,
      reason: 'Only commit/index metadata changed; the standard seal verified every executed source-file hash unchanged' };
    record.binding.sourceCommit = current.commit; record.sealedAt = new Date().toISOString(); writeFileSync(run.path, JSON.stringify(record, null, 2));
  }
  receipt.runs = receipt.runs.map(run => summarize(run.path));
  receipt.commit = current.commit; receipt.sealedSource = current.sealedSource; receipt.sealedAt = new Date().toISOString(); receipt.standardReceiptSha256 = sha256(readFileSync(join(standard, 'receipt.json')));
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2));
  const kitVersionPath = join(output, 'human-kit/version.json'); if (existsSync(kitVersionPath)) {
    const version = JSON.parse(readFileSync(kitVersionPath, 'utf8')); version.sourceCommit = current.commit; version.sourceManifestSha256 = current.sealedSource.manifestSha256; writeFileSync(kitVersionPath, JSON.stringify(version, null, 2));
  }
  writeFileSync(join(output, 'handoff-manifest.json'), JSON.stringify({ commit: receipt.commit, sourceManifestSha256: current.sealedSource.manifestSha256,
    receipt: { path: receiptPath, sha256: sha256(readFileSync(receiptPath)) }, standardReceipt: { path: join(standard, 'receipt.json'), sha256: receipt.standardReceiptSha256 },
    commands: current.commands.map(command => ({ command: command.command, exit: command.exit, exitCode: command.exitCode, counts: command.counts, log: command.log })), runs: receipt.runs.map(run => ({ path: run.path, sha256: run.sha256 })),
    limitations: receipt.limitations, archiveCautions: ['Keep raw run archives: failure attempts are separate evidence and are not erased by a successful rerun', 'Task data directories contain ephemeral management credentials; do not publish them or source logs without redaction', 'Copy receipt/standard logs/measurement JSON/immutable exports by digest before any worktree cleanup; no worktree deletion authorized', 'Historical #32 archive is distinct from this exact-source receipt; CI is not queried here'] }, null, 2));
  process.stdout.write(`Sealed #33 receipt ${receipt.commit}\n`);
} else {
  if (existsSync(receiptPath) || existsSync(join(standard, 'receipt.json'))) throw new Error('OUTPUT_ALREADY_HAS_EVIDENCE');
  const before = new Set(paths()), code = await runStandard(false), source = JSON.parse(readFileSync(join(standard, 'receipt.json'), 'utf8'));
  const runs = paths().filter(path => !before.has(path)).map(summarize), tests = source.commands.find(command => command.id === 'default-tests');
  const expected = ['H4b/serial', 'H4b/copies-2', 'H4b/copies-3', 'T02/original', 'T02/manual-same', 'T02/vane'];
  const failed = code !== 0 || source.conclusion !== 'passed-current-local-automation' || runs.length !== 6 || expected.some(key => !runs.some(run => `${run.kind}/${run.mode}` === key && run.outcome === 'passed' && run.cleanupConfirmed));
  const receipt = { schema: 1, generatedAt: new Date().toISOString(), commit: source.commit, sourceBefore: source.sourceBefore, sourceAfter: source.sourceAfter, standardReceipt: join(standard, 'receipt.json'), standardReceiptSha256: sha256(readFileSync(join(standard, 'receipt.json'))),
    tools: source.tools, configuration: source.configuration, nativeBinary: source.binary, cargoPaths: source.cargoPaths, commands: source.commands, nativeTestCounts: source.commands.find(command => command.id === 'native-tests')?.counts ?? null, defaultTestCounts: tests?.counts ?? null, runs,
    measuredPercentiles: runs.map(run => ({ group: `${run.kind}/${run.mode}/${run.track}/${run.coldWarm.fixture}/${run.coldWarm.application}`, n: 1, p50ElapsedMs: run.elapsedMs, p95ElapsedMs: run.elapsedMs, meaning: 'One observed pilot workload; no significance, speedup or acceptance claim' })),
    conclusion: failed ? 'failed-local-engineering' : 'passed-local-engineering-human-pending', decision: 'pending', issuesRemainOpen: [26, 33, 17],
    limitsMs: { windowsInventory: 2500, cleanup: 5000 }, limitations: ['Synthetic owned and Replay only; authenticated Agent, human quality/cost/decision pending', 'Windows executing host only; macOS/clean VM/real-model unverified', 'Full lifetime tree accounting unknown; snapshot CPU is cumulative per identity, never sum repeated snapshots', 'Private commit and resident working set separate; macOS does not share Windows private-commit semantics', 'Serial uses three fresh task copies one at a time; dual waves two; three prepared copies retain a two-running cap; artifact retention disk is measured, disk reclamation pending', 'Cold fixture/app does not mean OS or vendor cache cold; no global cache purges', 'Later Phase1A scope, WIP/main apply/external leases/Electron distribution deferred; no issue closure or downstream detailed tickets', 'Cooperative protection is not an OS sandbox; ACP code writes disabled', 'Per-phase intervals overlap; only measured whole-workload elapsed is wall total; human integration remains null'] };
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2)); process.exitCode = failed ? 1 : 0;
  process.stdout.write(`#33 ${receipt.conclusion}; default ${JSON.stringify(receipt.defaultTestCounts)}; ${runs.length} measured records\n`);
}
