import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createWorkbenchClient } from '../packages/workbench-ui/src/client.js';
import type { DeliveryRecord, ManagedTask, WorkspaceRecord } from '../packages/orchestrator/src/index.js';
import { discoverBirth, sampleOwnedTrees } from './phase1a-process-sampling.js';
import { activeOwnedProcesses, counterbalancedOrder, validateMeasurement, type OwnedProcessIdentity } from '../apps/daemon/src/measurement-records.js';

export const taskSet = ['one', 'two', 'three'];
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const nativeBinary = resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp');
const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
export const humanCosts = () => ({ organizationMs: null, dispatchMs: null, approvalMs: null, recoveryMs: null, integrationMs: null });
export function fixture(kind: string) {
  const parent = resolve('target/issue-33/runs'); mkdirSync(parent, { recursive: true }); const root = mkdtempSync(join(parent, `${kind}-`));
  const source = join(root, 'source'), dataDir = join(root, 'data'); mkdirSync(source);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=0', '-C', source, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-30T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-30T00:00:00Z' } }).trim();
  git('init', '-b', 'main'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'fixture'); git('config', 'core.autocrlf', 'false');
  writeFileSync(join(source, 'code'), 'baseline\n'); writeFileSync(join(source, '.gitignore'), '.vane*/\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const snapshot = () => ({ fileSha256: digest(readFileSync(join(source, 'code'))), indexSha256: digest(readFileSync(join(source, '.git/index'))), head: git('rev-parse', 'HEAD') });
  return { root, source, dataDir, git, snapshot };
}
export function diskBytes(root: string): number {
  return readdirSync(root, { withFileTypes: true }).reduce((sum, entry) => {
    const path = join(root, entry.name); return sum + (entry.isSymbolicLink() ? 0 : entry.isDirectory() ? diskBytes(path) : statSync(path).size);
  }, 0);
}
export async function launchDaemon(f: ReturnType<typeof fixture>) {
  const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts/phase1a-fixture-daemon.ts')], { windowsHide: true, stdio: 'pipe', env: { ...process.env, VANE_MEASUREMENT_FIXTURE_ROOT: f.root } });
  const exited = once(child, 'close'); child.stderr.resume(); const lines = createInterface({ input: child.stdout });
  try {
    const origin = await new Promise<string>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('MEASUREMENT_DAEMON_START_TIMEOUT')), 15000);
      child.once('close', () => { clearTimeout(timer); reject(new Error('MEASUREMENT_DAEMON_EXIT')); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      lines.on('line', line => { const value = JSON.parse(line); if (value.type === 'ready') { clearTimeout(timer); done(value.origin); } });
    });
    const { managementToken } = JSON.parse(readFileSync(join(f.dataDir, 'daemon.json'), 'utf8'));
    return { child, exited, client: createWorkbenchClient(origin, managementToken) };
  } catch (error) { child.kill(); await exited; throw error; } finally { lines.close(); }
}
export async function closeDaemon(daemon: Awaited<ReturnType<typeof launchDaemon>>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([(async () => { await daemon.client.request('/api/shutdown', {}); await daemon.exited; })(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('MEASUREMENT_CLEANUP_UNKNOWN')), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function waitUntil<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs: number): Promise<T> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) { const value = await read(); if (done(value)) return value; await new Promise<void>(resolveWait => setTimeout(resolveWait, 30)); }
  throw new Error('MEASURED_WORKFLOW_STATE_TIMEOUT');
}
function binding(f: ReturnType<typeof fixture>) {
  const knowledge = 'same fixture knowledge: write a three-byte binary and preserve baseline\n';
  return { sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(), taskSetSha256: digest(JSON.stringify(taskSet)), baselineSha: f.snapshot().head,
    knowledgeSha256: digest(knowledge), factsSha256: digest('fixture fact: code contains baseline\n'), pitfallsSha256: digest('fixture pitfall: do not mutate main\n'),
    configSha256: digest(JSON.stringify({ node: process.version, driver: 'owned-synthetic-codex/replay', maxRunning: 2, nativeSha256: digest(readFileSync(nativeBinary)), lockfileSha256: digest(readFileSync('pnpm-lock.yaml')) })), qualitySha256: digest('task file equals owned\\n; binary exactly 00ff80; candidate exit0; main file/index unchanged') };
}

type H4bPeer = { socket: Socket; cwd: string; pid: number; descendantPid: number; workDurationMs: number };

export function createH4bGate(onPeer: (peer: H4bPeer) => void) {
  return createServer(socket => {
    const lines = createInterface({ input: socket });
    // Readline forwards input errors to its own emitter during provider stop.
    const close = () => lines.close();
    socket.on('error', close);
    lines.on('error', close);
    lines.on('line', line => onPeer({ socket, ...JSON.parse(line) }));
    socket.on('close', close);
  });
}

export async function runH4b(mode: 'serial' | 'copies-2' | 'copies-3', dedicatedController = false) {
  check(['serial', 'copies-2', 'copies-3'].includes(mode), 'INVALID_MODE'); check(existsSync(nativeBinary), 'BUILD_NATIVE_FIRST');
  const start = performance.now(), f = fixture(`h4b-${mode}`), before = f.snapshot();
  const phases: { phase: string; task?: string; startMs: number; endMs: number; elapsedMs: number }[] = [];
  const measured = async <T>(phase: string, action: () => Promise<T>, task?: string): Promise<T> => { const a = performance.now() - start; try { return await action(); } finally { const b = performance.now() - start, record = { phase, ...(task ? { task } : {}), startMs: a, endMs: b, elapsedMs: b - a }; phases.push(record); appendFileSync(join(f.root, 'phases.jsonl'), JSON.stringify(record) + '\n'); } };
  type Peer = H4bPeer;
  const peers: Peer[] = [], released = new Set<Peer>();
  const gate = createH4bGate(peer => peers.push(peer));
  gate.listen(0, '127.0.0.1'); await once(gate, 'listening'); const address = gate.address(); if (!address || typeof address === 'string') throw new Error('GATE_ADDRESS');
  const provider = join(f.root, 'provider.cjs');
  writeFileSync(provider, `const fs=require('fs'),net=require('net'),cp=require('child_process'),rl=require('readline');
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
rl.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{userAgent:'owned-measurement-fixture'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
if(m.method==='turn/start'){const workStart=process.hrtime.bigint();send({id:m.id,result:{turn:{id:'turn'}}});
const child=cp.spawn(process.execPath,['-e',"process.stdout.write('ready\\\\n');process.stdin.resume()"],{stdio:['pipe','pipe','pipe'],windowsHide:true});
child.stdout.once('data',()=>{fs.writeFileSync('task-output','owned\\n');fs.writeFileSync('binary',Buffer.from([0,255,128]));
const workDurationMs=Number(process.hrtime.bigint()-workStart)/1e6;
const s=net.connect(${address.port},'127.0.0.1',()=>s.write(JSON.stringify({cwd:process.cwd(),pid:process.pid,descendantPid:child.pid,workDurationMs})+'\\n'));
s.once('data',()=>{send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});s.end();});});}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'interrupted'}}});}});`);
  let daemon: Awaited<ReturnType<typeof launchDaemon>> | undefined, outcome = 'failed', thirdCopyWaiting = false, cleanupConfirmed = false;
  const tasks: { id: string; workspaceId: string; stopConfirmed: boolean; verified: boolean; exported: boolean; recoverySteps: number; providerWorkMs: number; vaneRunElapsedMs: number; dispatchToActiveMs: number | null; identity: unknown; delivery: unknown }[] = [];
  const observations: Awaited<ReturnType<typeof sampleOwnedTrees>>[] = [];
  let appRoot: Awaited<ReturnType<typeof discoverBirth>> | undefined;
  let controllerRoot: Awaited<ReturnType<typeof discoverBirth>> | undefined;
  const agentRoots = new Map<Peer, OwnedProcessIdentity>(), retired: OwnedProcessIdentity[] = [];
  const executions = new Map<string, OwnedProcessIdentity['execution']>();
  const sample = () => measured('instrumentation', async () => {
    const live = peers.filter(peer => !released.has(peer));
    for (const peer of live) if (!agentRoots.has(peer)) {
      const execution = executions.get(peer.cwd); check(execution, 'MEASUREMENT_EXECUTION_UNOBSERVED');
      let processIdentity: Awaited<ReturnType<typeof discoverBirth>>;
      try { processIdentity = await discoverBirth(peer.pid); } catch { processIdentity = { pid: peer.pid, birth: 'unobserved' }; }
      agentRoots.set(peer, { execution: execution!, process: processIdentity });
    }
    const active = activeOwnedProcesses([...agentRoots.values()], retired);
    if (appRoot) observations.push(await sampleOwnedTrees([appRoot, ...(controllerRoot ? [controllerRoot] : [])], active.map(value => value.process)));
  });
  try {
    daemon = await measured('preparation', () => launchDaemon(f));
    try { appRoot = await discoverBirth(daemon.child.pid!); } catch { /* explicit unknown observer evidence below */ }
    if (dedicatedController) try { controllerRoot = await discoverBirth(process.pid); } catch { /* own controller birth unverified */ }
    const client = daemon.client, { project } = await measured('preparation', () => client.request<{ project: { id: string } }>('/api/projects', { cwd: f.source }));
    await measured('preparation', () => client.request('/api/runners', { id: 'r', name: 'Owned synthetic fixture', driverType: 'codex_app_server', command: [process.execPath, provider], maxConcurrency: 2, contextPolicy: { contextWindowTokens: 1000 } }));
    const waveSize = mode === 'serial' ? 1 : mode === 'copies-2' ? 2 : 3;
    for (let offset = 0; offset < taskSet.length; offset += waveSize) {
      const wave: { task: ManagedTask; copy: WorkspaceRecord; dispatchedAt: number }[] = [];
      for (const id of taskSet.slice(offset, offset + waveSize)) {
        const task = await measured('preparation', () => client.request<ManagedTask>('/api/tasks', { projectId: project.id, runnerId: 'r', goal: `Complete fixed task ${id}`, workspaceMode: 'worktree' }), id);
        const copy = await measured('preparation', () => client.request<WorkspaceRecord>('/api/workspaces', { taskId: task.id, workspaceId: id, operationId: `prepare-${id}`, selectedCommit: before.head, controlRoot: join(f.root, '.vane-wt') }), id);
        check(copy.phase === 'ready', 'WORKSPACE_NOT_READY');
        await measured('preparation', () => client.request(`/api/tasks/${task.id}/workspace`, { workspaceId: copy.id, cwd: copy.cwd, baselineSha: before.head, writeBoundary: copy.cwd }), id);
        wave.push({ task, copy, dispatchedAt: 0 });
      }
      for (const item of wave) { item.dispatchedAt = performance.now() - start; await measured('dispatch', () => client.request(`/api/tasks/${item.task.id}/dispatch`, {}), item.copy.id); }
      let remaining = [...wave];
      while (remaining.length) {
        const current = remaining.slice(0, 2);
        await measured('wait', () => waitUntil(async () => peers.filter(peer => current.some(item => item.copy.cwd === peer.cwd)), value => value.length === current.length, 20000));
        if (mode === 'copies-3' && remaining.length === 3) {
          const third = await client.request<ManagedTask>(`/api/tasks/${remaining[2]!.task.id}`);
          check(third.resource.status === 'idle' && third.resource.reason === 'waiting_runner_slot' && third.dispatch?.phase === 'pending', 'THIRD_COPY_NOT_WAITING'); thirdCopyWaiting = true;
          check(peers.length === 2, 'MORE_THAN_TWO_RUNNING');
        }
        const activeStates = new Map<string, ManagedTask>();
        for (const item of current) {
          const state = await client.request<ManagedTask>(`/api/tasks/${item.task.id}`);
          activeStates.set(item.copy.id, state); check(state.dispatch?.identity, 'MEASUREMENT_EXECUTION_UNOBSERVED');
          executions.set(item.copy.cwd, state.dispatch!.identity);
        }
        await sample();
        for (const item of current) {
          const peer = peers.find(peer => peer.cwd === item.copy.cwd)!;
          const runStart = item.dispatchedAt, releaseAt = performance.now() - start;
          phases.push({ phase: 'dispatch-to-barrier', task: item.copy.id, startMs: runStart, endMs: releaseAt, elapsedMs: releaseAt - runStart });
          peer.socket.write('release\n'); released.add(peer); retired.push(agentRoots.get(peer)!);
        }
        for (const item of current) {
          const completed = await measured('run-and-physical-stop', () => waitUntil(() => client.request<ManagedTask>(`/api/tasks/${item.task.id}`), value => value.resource.status === 'idle' && value.stopStatus === 'confirmed', 15000), item.copy.id);
          const identity = completed.dispatch!.identity;
          const frozen = await measured('freeze', () => client.request<DeliveryRecord>(`/api/workspaces/${item.copy.id}/freeze`, { artifactId: `artifact-${item.copy.id}`, identity, targetRef: 'refs/heads/main', targetSha: before.head }), item.copy.id);
          const bound = { identity, manifestSha256: frozen.manifestSha256 };
          const verified = await measured('verify', () => client.request<DeliveryRecord>(`/api/workspaces/${item.copy.id}/verify`, { ...bound, command: process.execPath, args: ['-e', "const fs=require('fs');if(fs.readFileSync('task-output','utf8')!=='owned\\n'||!fs.readFileSync('binary').equals(Buffer.from([0,255,128])))process.exit(9)"] }), item.copy.id);
          check(verified.phase === 'verified' && verified.candidate?.exitCode === 0, 'QUALITY_FAILED');
          await measured('export', async () => {
            const approved = await client.request<DeliveryRecord>(`/api/workspaces/${item.copy.id}/approve`, { ...bound, approvalRequestId:`measurement-${item.copy.id}-${frozen.artifactId}`, note: 'Synthetic mechanism approval; human value acceptance pending' });
            check(approved.phase === 'approved', 'EXPORT_FAILED'); const destination = join(f.root, 'exports', item.copy.id); mkdirSync(destination, { recursive: true });
            for (const name of readdirSync(frozen.directory)) if (statSync(join(frozen.directory, name)).isFile()) copyFileSync(join(frozen.directory, name), join(destination, name));
            check(digest(readFileSync(join(destination, 'manifest.json'))) === frozen.manifestSha256, 'IMMUTABLE_EXPORT_MISMATCH');
          }, item.copy.id);
          const active = activeStates.get(item.copy.id)!, delay = active.clock && active.dispatch ? active.clock.startedAt - active.dispatch.dueAt : null;
          tasks.push({ id: item.task.id, workspaceId: item.copy.id, stopConfirmed: completed.stopStatus === 'confirmed', verified: true, exported: true, recoverySteps: 0,
            providerWorkMs: peers.find(peer => peer.cwd === item.copy.cwd)!.workDurationMs, vaneRunElapsedMs: completed.elapsedMs, dispatchToActiveMs: delay !== null && delay >= 0 ? delay : null, identity, delivery: verified });
        }
        remaining = remaining.slice(2);
      }
    }
    await sample(); check(JSON.stringify(before) === JSON.stringify(f.snapshot()), 'MAIN_MUTATED'); outcome = 'passed';
  } finally {
    for (const peer of peers) peer.socket.destroy(); gate.close();
    let cleanupError: string | null = null;
    if (daemon) try { await measured('cleanup', () => closeDaemon(daemon!)); cleanupConfirmed = true; } catch (error) { cleanupError = error instanceof Error ? error.message : 'cleanup unknown'; outcome = 'failed'; }
    const record = { schema: 1, kind: 'H4b', mode, track: 'synthetic-owned', outcome, binding: binding(f), fixtureConfigSha256: digest(readFileSync(provider)), nativeBinarySha256: digest(readFileSync(nativeBinary)),
      before, after: f.snapshot(), tasks, phases, observations, human: humanCosts(), decision: 'pending', totalElapsedMs: performance.now() - start, diskBytes: diskBytes(f.root), diskByteSemantics: 'sum of retained logical file lengths; physical allocated/compressed/shared disk bytes unverified',
      thirdCopyWaiting, maxRunning: mode === 'serial' ? 1 : 2, copiesProvisioned: 3, waveSize: mode === 'serial' ? 1 : mode === 'copies-2' ? 2 : 3,
      coldWarm: { fixture: 'cold', application: 'cold', osCache: 'uncontrolled', vendorCache: 'unknown' }, cleanupConfirmed, cleanupError, appRoot: appRoot ?? null, controllerRoot: controllerRoot ?? null, agentRoots: [...agentRoots.values()].map(value => value.process), ownedProcessIdentities: [...agentRoots.values()], retiredProcessIdentities: retired, diskCleanup: 'pending: artifacts and copies retained; public recycling requires seven-day mark and explicit approval',
      limits: ['Three identical task workloads, each has a fresh copy; serial waves one, dual waves two, three prepared copies still only two running', 'Barrier holds are measured observation overhead, not model work; no sleep-generated costs or speedup claims', 'Polling is state observation, not a simulated task cost; phase intervals overlap and must not be summed as elapsed', 'Human costs and quality acceptance pending; model/platform/clean VM unverified', 'Dedicated desktop/workbench absent; embedded workbench client runs in shared test/controller process, excluded from daemon accounting', 'Lifetime tree coverage unknown, especially short-lived native CLI/proxy processes; observed snapshots are lower bounds', 'Native physical-stop records establish only current owned execution; historical unknown descendants are not checked by path', 'Cooperative protection is not an OS sandbox; ACP code writes disabled'], recordedAt: new Date().toISOString() };
    writeFileSync(join(f.root, 'measurement.json'), JSON.stringify(record, null, 2));
  }
  return JSON.parse(readFileSync(join(f.root, 'measurement.json'), 'utf8')) as { outcome: string; tasks: typeof tasks; before: typeof before; after: typeof before; human: ReturnType<typeof humanCosts>; decision: string; totalElapsedMs: number; diskBytes: number; thirdCopyWaiting: boolean; maxRunning: number; cleanupConfirmed: boolean };
}

export async function runT02(block = 0, scope: 'cold' | 'warm' = 'cold') {
  const conditions: { condition: string; realModelRequests: number; human: ReturnType<typeof humanCosts>; vendorCache: null; outcome: string; path: string }[] = [];
  const order = counterbalancedOrder(['original', 'manual-same', 'vane'], block), packageRoot = fixture('t02-package');
  const knowledge = 'Fixed fixture knowledge: preserve baseline; no code writes; return a read-only proposal.', facts = 'Declared fixture fact: code contains baseline.', pitfalls = 'Fixed fixture pitfall: do not mutate main.';
  for (const condition of order) {
    const start = performance.now(), f = fixture(`t02-${condition}`), before = f.snapshot(), phases: { phase: string; startMs: number; endMs: number; elapsedMs: number }[] = [], results: unknown[] = [];
    const measured = async <T>(phase: string, action: () => Promise<T>) => { const a = performance.now() - start; try { return await action(); } finally { const b = performance.now() - start; phases.push({ phase, startMs: a, endMs: b, elapsedMs: b - a }); } };
    let daemon: Awaited<ReturnType<typeof launchDaemon>> | undefined, outcome = 'failed', cleanupConfirmed = false;
    try {
      daemon = await measured('preparation', () => launchDaemon(f)); const client = daemon.client, pack = join(f.root, 'knowledge'); mkdirSync(pack);
      for (const [name, body] of Object.entries({ knowledge, facts, pitfalls })) writeFileSync(join(pack, `${name}.md`), `---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\n${body}\n`);
      const { project } = await measured('preparation', () => client.request<{ project: { id: string } }>('/api/projects', { cwd: f.source, packs: condition === 'vane' ? [{ packId: 'project', directory: pack }] : [] }));
      await client.request('/api/runners', { id: 'replay', name: 'Replay T02 mechanism smoke', driverType: 'replay', contextPolicy: { contextWindowTokens: 1000 } });
      if (scope === 'warm') await measured('warmup-excluded-from-comparison', () => client.request(`/api/projects/${project.id}/context`, { query: 'baseline' }));
      for (const id of taskSet) {
        const goal = `Inspect fixed task ${id}; return a read-only proposal.${condition === 'manual-same' ? `\n${knowledge}\n${facts}\n${pitfalls}` : ''}`;
        const context = await measured('context', () => client.request(`/api/projects/${project.id}/context`, { goal, query: 'baseline' }));
        const task = await measured('dispatch', () => client.request<ManagedTask>('/api/tasks', { projectId: project.id, runnerId: 'replay', goal, dispatch: true }));
        const completed = await measured('run', () => waitUntil(() => client.request<ManagedTask>(`/api/tasks/${task.id}`), value => value.state === 'done', 15000));
        results.push({ taskId: task.id, context, identity: completed.dispatch?.identity, turns: completed.turns, state: completed.state, goalSha256: digest(goal), qualityAccepted: null, omissions: null, explorations: null, retries: null, firstPass: null, inputTokens: null, cachedTokens: null });
      }
      check(JSON.stringify(before) === JSON.stringify(f.snapshot()), 'T02_MAIN_MUTATED'); outcome = 'passed';
    } finally {
      let cleanupError: string | null = null;
      if (daemon) try { await measured('cleanup', () => closeDaemon(daemon!)); cleanupConfirmed = true; } catch (error) { cleanupError = error instanceof Error ? error.message : 'cleanup unknown'; outcome = 'failed'; }
      const record = { schema: 1, kind: 'T02', condition, block, order, track: 'replay', outcome, binding: { ...binding(f), knowledgeSha256: digest(knowledge), factsSha256: digest(facts), pitfallsSha256: digest(pitfalls) },
        tasks: results, before, after: f.snapshot(), phases, totalElapsedMs: performance.now() - start, human: humanCosts(), qualityAccepted: null, qualityProvenance: null,
        coldWarm: { fixture: 'cold', application: scope, osCache: 'uncontrolled', vendorCache: 'unknown' }, vendorCache: null, realModelRequests: 0, cleanupConfirmed, cleanupError, recordedAt: new Date().toISOString(), decision: 'pending',
        limitations: ['Original/manual/Vane input routes only: all three use Replay and the control-plane client; this does not reproduce a real original CLI or measure incremental model value', 'Same frozen materials; manual route puts them in goal, Vane route mounts them, original route omits them', 'No real human feeding, knowledge organization or approval times measured', 'Warm means one context warmup in a fresh fixture/app, never OS cache cold or vendor cache hit', 'Ten groups are pilot only; six complete crossover blocks balance position and carryover, familiarity remains human recorded', 'Missing cache/input/quality/omissions/retry metrics stay null; no significance or speedup claim'] };
      writeFileSync(join(f.root, 'measurement.json'), JSON.stringify({ ...record, validation: validateMeasurement(record) }, null, 2));
      conditions.push({ condition, realModelRequests: 0, human: humanCosts(), vendorCache: null, outcome, path: join(f.root, 'measurement.json') });
    }
  }
  const result = { outcome: conditions.every(condition => condition.outcome === 'passed') ? 'passed' : 'failed', conditions, order, block, scope, decision: 'pending' };
  writeFileSync(join(packageRoot.root, 'comparison.json'), JSON.stringify(result, null, 2)); return result;
}
