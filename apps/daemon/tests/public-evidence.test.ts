import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { expect, test, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DeliveryRecord, ManagedRunbook, ManagedTask, WorkspaceRecord } from '@vane/orchestrator';
import { createWorkbenchClient } from '../../../packages/workbench-ui/src/client.js';
import { startDaemon } from '../src/server.js';

const nativeBinary = resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp');
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const supported = process.platform === 'win32' || process.platform === 'darwin';
function fixture(name: string) {
  const parent = resolve('target/issue-32/scenarios'); mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, `${name}-`)), source = join(root, 'source'), dataDir = join(root, 'data'); mkdirSync(source);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=0', '-C', source, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'fixture'); git('config', 'core.autocrlf', 'false');
  writeFileSync(join(source, 'code'), 'baseline\n'); writeFileSync(join(source, '.gitignore'), '.vane*/\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const snapshot = () => ({ fileSha256: digest(readFileSync(join(source, 'code'))), indexSha256: digest(readFileSync(join(source, '.git/index'))), head: git('rev-parse', 'HEAD') });
  const before = snapshot(), actions: unknown[] = [], samples: { action: string; durationMs: number }[] = [];
  return { root, source, dataDir, git, before, actions, samples, save(outcome: string, extra: object = {}) {
    const values = samples.map(sample => sample.durationMs).sort((a, b) => a - b);
    writeFileSync(join(root, 'evidence.json'), JSON.stringify({ schema: 1, scenario: name, outcome, platform: process.platform, cwd: process.cwd(), sourceCwd: source,
      sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(), nodeVersion: process.version,
      configSha256: digest(readFileSync('vitest.config.ts')), packageReceipt: resolve('target/issue-32/receipt.json'),
      nativeBinary, nativeBinarySha256: digest(readFileSync(nativeBinary)), before, after: snapshot(), actions, samples,
      requestLatency: values.length ? { n: values.length, p50Ms: values[Math.ceil(values.length * .5) - 1], p95Ms: values[Math.ceil(values.length * .95) - 1], meaning: 'Observed heterogeneous HTTP requests; see samples, not an SLO' } : null, ...extra }, null, 2));
  } };
}
function trackedClient(f: ReturnType<typeof fixture>, client: ReturnType<typeof createWorkbenchClient>) {
  return { ...client, async request<T>(path: string, body?: unknown): Promise<T> {
    const start = performance.now();
    try { const result = await client.request<T>(path, body); f.actions.push({ path, result }); return result; }
    finally { f.samples.push({ action: path, durationMs: performance.now() - start }); }
  } };
}

test.skipIf(!supported)('P1R-15 C2/C4/T03/W01/W03/W08/W10 workbench dual-copy barrier, physical descendants, immutable delivery and restart', async () => {
  const f = fixture('dual-copy'), controlRoot = join(f.root, '.vane-wt');
  const peers: { socket: Socket; cwd: string; pid: number; descendantPid: number }[] = [];
  let releaseReady!: () => void;
  const bothReady = new Promise<void>(done => { releaseReady = done; });
  const gate = createServer(socket => {
    socket.on('error', () => {});
    const lines = createInterface({ input: socket });
    lines.on('line', line => { peers.push({ socket, ...JSON.parse(line) as { cwd: string; pid: number; descendantPid: number } }); if (peers.length === 2) releaseReady(); });
    socket.on('close', () => lines.close());
  });
  gate.listen(0, '127.0.0.1'); await once(gate, 'listening'); const address = gate.address(); if (!address || typeof address === 'string') throw new Error('GATE_ADDRESS');
  const provider = join(f.root, 'provider.cjs');
  // Completion is gated by two independently owned providers and ready descendants,
  // never by timing. ACP code writes remain disabled; this is a synthetic Codex peer.
  writeFileSync(provider, `const fs=require('fs'),net=require('net'),cp=require('child_process'),rl=require('readline');
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
rl.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{userAgent:'deterministic-fixture'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn'}}});
const child=cp.spawn(process.execPath,['-e',"process.stdout.write('ready\\\\n');process.stdin.resume()"],{stdio:['pipe','pipe','pipe'],windowsHide:true});
child.stdout.once('data',()=>{fs.writeFileSync('code','owned '+process.cwd()+'\\n');fs.writeFileSync('binary',Buffer.from([0,255,128]));
const socket=net.connect(${address.port},'127.0.0.1',()=>socket.write(JSON.stringify({cwd:process.cwd(),pid:process.pid,descendantPid:child.pid})+'\\n'));
socket.once('data',()=>{socket.end();send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});});});}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'interrupted'}}});}});`);
  const binaryHash = digest(readFileSync(nativeBinary));
  const approval = (command: string, args: readonly string[]) => ({ platform: process.platform, implementationVersion: binaryHash, nativeBinarySha256: binaryHash,
    evidenceId: 'P1R-15-synthetic-native-mechanism', controlledStart: true as const, ownership: true as const, physicalStop: true as const,
    approvalId: 'fixture-command-only', command, args });
  const options = { dataDir: f.dataDir, nativeBinary, nativeImplementationVersion: binaryHash, workspaceRoots: [controlRoot],
    authorizeCodeWrite: async (_task: ManagedTask, _copy: WorkspaceRecord, runner: { command: readonly string[] }) => runner.command[1] === provider ? approval(runner.command[0]!, runner.command.slice(1)) : undefined,
    authorizeDeliveryVerification: async (request: { command: string; args: readonly string[] }) => request.command === process.execPath ? approval(request.command, request.args) : undefined };
  let daemon = await startDaemon(options), client = createWorkbenchClient(daemon.origin, daemon.managementToken);
  let unsubscribe = () => {}, outcome = 'failed'; const copies: WorkspaceRecord[] = [], identities: unknown[] = [], deliveries: DeliveryRecord[] = [];
  const request = async <T>(path: string, body?: unknown): Promise<T> => {
    const start = performance.now();
    try { const result = await client.request<T>(path, body); f.actions.push({ path, result }); return result; }
    finally { f.samples.push({ action: path, durationMs: performance.now() - start }); }
  };
  try {
    let connected!: () => void; const connection = new Promise<void>(done => { connected = done; }); let updates = 0;
    unsubscribe = client.subscribe(state => { if (state === 'connected') connected(); if (state === 'updated') updates++; });
    await connection;
    const { project } = await request<{ project: { id: string } }>('/api/projects', { cwd: f.source });
    await request('/api/runners', { id: 'r', name: 'Deterministic native peer', driverType: 'codex_app_server', command: [process.execPath, provider], maxConcurrency: 2, contextPolicy: { contextWindowTokens: 1000 } });
    const tasks: ManagedTask[] = [];
    for (const id of ['one', 'two']) {
      const task = await request<ManagedTask>('/api/tasks', { projectId: project.id, runnerId: 'r', goal: `Write ${id}`, workspaceMode: 'worktree' }); tasks.push(task);
      const copy = await request<WorkspaceRecord>('/api/workspaces', { taskId: task.id, workspaceId: id, operationId: `prepare-${id}`, selectedCommit: f.before.head, controlRoot }); copies.push(copy);
      expect(copy.phase).toBe('ready');
      await request(`/api/tasks/${task.id}/workspace`, { workspaceId: copy.id, cwd: copy.cwd, baselineSha: f.before.head, writeBoundary: copy.cwd });
    }
    for (const task of tasks) await request(`/api/tasks/${task.id}/dispatch`, {});
    try { await Promise.race([bothReady, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error('DUAL_COPY_PHASE_BARRIER_TIMEOUT')), 20000); timer.unref(); })]); }
    finally { for (const task of tasks) f.actions.push({ barrierTask: await client.request(`/api/tasks/${task.id}`) }); }
    expect(peers.map(peer => peer.cwd).sort()).toEqual(copies.map(copy => copy.cwd).sort());
    for (const task of tasks) expect((await request<ManagedTask>(`/api/tasks/${task.id}`)).resource.status).toBe('active');
    f.actions.push({ barrier: 'both_owned_providers_and_descendants_ready', peers: peers.map(peer => ({ cwd: peer.cwd, pid: peer.pid, descendantPid: peer.descendantPid })) });
    for (const peer of peers) peer.socket.write('release\n');
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i]!, copy = copies[i]!; let current!: ManagedTask;
      await vi.waitFor(async () => { current = await client.request(`/api/tasks/${task.id}`); expect(current.resource.status).toBe('idle'); expect(current.stopStatus).toBe('confirmed'); }, { timeout: 15000, interval: 30 });
      expect(current.inReview).toBe(true); const identity = current.dispatch!.identity; identities.push(identity);
      for (const peer of peers.filter(peer => peer.cwd === copy.cwd)) for (const pid of [peer.pid, peer.descendantPid]) expect(() => process.kill(pid, 0)).toThrow();
      const { token } = await client.request<{ token: string }>('/api/session-credentials', { projectId: project.id, taskId: task.id, runId: identity.runId, workspaceId: copy.id, role: 'Worker', accessMode: 'read_only' });
      const forbidden = await fetch(`${daemon.origin}/api/workspaces/${copy.id}/freeze`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' }); expect(forbidden.status).toBe(403);
      const mcp = new Client({ name: 'P1R-15-workbench', version: '1' });
      try { await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', daemon.origin), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })); expect((await mcp.listTools()).tools.some(tool => tool.name === 'search_knowledge')).toBe(true);
        expect((await mcp.callTool({ name: 'search_knowledge', arguments: { projectId: project.id, query: 'safe', mode: 'inspect' } })).isError).not.toBe(true); }
      finally { await mcp.close(); }
      const frozen = await request<DeliveryRecord>(`/api/workspaces/${copy.id}/freeze`, { artifactId: `artifact-${copy.id}`, identity, targetRef: 'refs/heads/main', targetSha: f.before.head });
      const bound = { identity, manifestSha256: frozen.manifestSha256 };
      await expect(client.request(`/api/workspaces/${copy.id}/verify`, { ...bound, manifestSha256: '0'.repeat(64), command: process.execPath, args: [] })).rejects.toThrow();
      const verified = await request<DeliveryRecord>(`/api/workspaces/${copy.id}/verify`, { ...bound, command: process.execPath,
        args: ['-e', i === 0 ? "if(require('fs').readFileSync('binary').length!==3)process.exit(9)" : 'process.exit(9)'] });
      expect(verified.phase).toBe(i === 0 ? 'verified' : 'pending'); expect(verified.candidate?.exitCode).toBe(i === 0 ? 0 : 9); deliveries.push(verified);
      expect(digest(readFileSync(join(frozen.directory, 'manifest.json')))).toBe(frozen.manifestSha256);
      if (i === 0) await request(`/api/workspaces/${copy.id}/approve`, { ...bound, approvalRequestId:`public-evidence-${copy.id}`, note: 'Synthetic approval mechanism; human T02/H4b remains unverified' });
      else expect(verified.error).toBe('DELIVERY_CANDIDATE_VALIDATION_FAILED');
      expect(readFileSync(join(copy.cwd, 'binary'))).toEqual(Buffer.from([0, 255, 128]));
      f.actions.push({ task: current, rejectedWorkerEscalation: forbidden.status, staleManifestRejected: true, physicallyStopped: true });
    }
    const sibling = deliveries[0]!, second = deliveries[1]!;
    f.git('update-ref', sibling.branch!, f.before.head, sibling.candidate!.commitSha);
    await expect(client.request('/api/workspaces/two/verify', { identity: second.identity, manifestSha256: second.manifestSha256, command: process.execPath, args: ['-e', 'process.exit(0)'] })).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');
    f.git('update-ref', sibling.branch!, sibling.candidate!.commitSha, f.before.head);
    f.actions.push({ siblingRefTamperRejected: true, restoredWithExactRefCas: true });
    expect(updates).toBeGreaterThan(0); unsubscribe(); unsubscribe = () => {}; await daemon.close(); daemon = await startDaemon(options); client = createWorkbenchClient(daemon.origin, daemon.managementToken);
    for (let i = 0; i < copies.length; i++) expect((await request<WorkspaceRecord>(`/api/workspaces/${copies[i]!.id}`)).payload.delivery?.phase).toBe(i === 0 ? 'approved' : 'pending');
    expect(f.git('rev-parse', 'HEAD')).toBe(f.before.head);
    expect(digest(readFileSync(join(f.source, 'code')))).toBe(f.before.fileSha256); expect(digest(readFileSync(join(f.source, '.git/index')))).toBe(f.before.indexSha256);
    outcome = 'passed';
  } finally {
    unsubscribe(); for (const peer of peers) peer.socket.destroy(); gate.close();
    try { await daemon.close(); } finally { f.save(outcome, { copies, identities, deliveries, inactiveProcesses: peers.map(peer => ({ pid: peer.pid, descendantPid: peer.descendantPid })) }); }
  }
});

test.skipIf(!supported)('P1R-15 T05/T08 Replay workbench survives abnormal daemon exit without duplicate Run or main mutation', async () => {
  const f = fixture('replay-crash'); let outcome = 'failed';
  const launch = async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('apps/daemon/src/main.ts')], { cwd: process.cwd(), windowsHide: true, stdio: 'pipe', env: { ...process.env, VANE_DATA_DIR: f.dataDir, VANE_NATIVE_BINARY: nativeBinary } });
    const exited = once(child, 'close'); child.stderr.resume(); const lines = createInterface({ input: child.stdout });
    try { const origin = await new Promise<string>((done, reject) => { const timer = setTimeout(() => reject(new Error('DAEMON_STARTUP_TIMEOUT')), 15000);
      child.once('close', () => { clearTimeout(timer); reject(new Error('DAEMON_STARTUP_FAILED')); }); child.once('error', reject);
      lines.on('line', line => { const message = JSON.parse(line) as { type: string; origin: string }; if (message.type === 'ready') { clearTimeout(timer); done(message.origin); } }); });
      const { managementToken } = JSON.parse(readFileSync(join(f.dataDir, 'daemon.json'), 'utf8')) as { managementToken: string };
      return { child, exited, client: trackedClient(f, createWorkbenchClient(origin, managementToken)) };
    } catch (error) { child.kill(); await exited; throw error; } finally { lines.close(); }
  };
  let daemon = await launch();
  try {
    const { project } = await daemon.client.request<{ project: { id: string } }>('/api/projects', { cwd: f.source });
    await daemon.client.request('/api/runners', { id: 'replay', name: 'Replay', driverType: 'replay', contextPolicy: { contextWindowTokens: 1000 } });
    const created = await daemon.client.request<ManagedTask>('/api/tasks', { projectId: project.id, runnerId: 'replay', goal: 'Inspect only', dispatch: true }); let completed!: ManagedTask;
    await vi.waitFor(async () => { completed = await daemon.client.request(`/api/tasks/${created.id}`); expect(completed.state).toBe('done'); }, { timeout: 15000, interval: 30 });
    f.actions.push({ action: 'completed-before-crash', task: completed }); daemon.child.kill('SIGKILL'); await daemon.exited;
    daemon = await launch(); const recovered = await daemon.client.request<ManagedTask>(`/api/tasks/${created.id}`);
    expect(recovered.state).toBe('done'); expect(recovered.dispatch!.identity).toEqual(completed.dispatch!.identity); expect(recovered.turns).toBe(1);
    f.actions.push({ action: 'recovered-after-abnormal-exit', task: recovered }); outcome = 'passed';
  } finally { await daemon.client.request('/api/shutdown', {}); await daemon.exited; f.save(outcome, { realModelRequests: 0 }); }
});

test.skipIf(!supported)('P1R-15 T12/C4/S06 Replay workbench stops after two nonconverging rounds and rejects stale approval', async () => {
  const f = fixture('runbook-replay'), replay = join(f.root, 'replay.json');
  writeFileSync(replay, JSON.stringify([{ type: 'text_delta', text: JSON.stringify({ verdict: 'revise', issues: ['Need independently verified evidence'] }) }]));
  const daemon = await startDaemon({ dataDir: f.dataDir, nativeBinary }), client = trackedClient(f, createWorkbenchClient(daemon.origin, daemon.managementToken)); let outcome = 'failed';
  try {
    const { project } = await client.request<{ project: { id: string } }>('/api/projects', { cwd: f.source });
    await client.request('/api/runners', { id: 'replay', name: 'Replay nonconvergence', driverType: 'replay', command: [replay], maxConcurrency: 3, contextPolicy: { contextWindowTokens: 1000 } });
    const created = await client.request<ManagedRunbook>('/api/runbooks', { projectId: project.id, goal: 'Compare blinded proposals', writerRunnerIds: ['replay', 'replay'] }); let book!: ManagedRunbook;
    await vi.waitFor(async () => { book = await client.request(`/api/runbooks/${created.id}`); expect(book.status).toBe('in_review'); }, { timeout: 45000, interval: 30 });
    expect(book.outcome).toBe('arbitration_required'); expect(book.rounds).toHaveLength(2);
    await expect(client.request(`/api/runbooks/${book.id}/review`, { revision: book.revision - 1, artifactDigest: book.artifactDigest, decision: 'accept', note: 'Stale simulated reviewer' })).rejects.toThrow();
    f.actions.push({ action: 'two-round-arbitration', book, staleApprovalRejected: true }); outcome = 'passed';
  } finally { await daemon.close(); f.save(outcome, { realModelRequests: 0, humanAcceptance: 'pending' }); }
});
