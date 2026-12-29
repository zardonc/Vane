import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {fileURLToPath} from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { RuntimeStore, RunnerRegistry, SessionManager, TaskService, ProposalService, isExecutingRun } from '@vane/orchestrator';
import { CodexAppServerDriver, ReplayDriver,sameExecutionIdentity, type ReplayStep } from '@vane/agent-gateway';
import { z } from 'zod';
import { discoverProject } from '@vane/knowledge-factory';
import { acquireDataDir, acquireTarget } from './native-lock.js';
import { privateDirectory, requireRegularFile, writePrivate } from './private-files.js';
import { bearer, boundary, Credentials, type Principal, type SessionScope } from './auth.js';
import { Projects } from './projects.js';
import { diagnose } from './doctor.js';
import { mcpRequest } from './mcp.js';
import { previewContext } from './context.js';
import {selectMcpTransport} from './transport.js';
import {proposalSchema,observationSchema,knowledgeScopeSchema} from './request-schemas.js';
import {optionalExecutionBasis,recordObservation,executionObservations,type ExecutionBasis,type ExecutionObservation} from './execution-evidence.js';
import { body,json,serveStatic,requestError } from './http.js';
import { taskRoutes } from './task-routes.js';
import { proposalRoutes } from './proposal-routes.js';

export interface DaemonOptions {
  readonly dataDir: string; readonly nativeBinary: string; readonly port?: number;
  readonly automatic?: boolean; readonly idleMs?: number; readonly staticDirectory?: string;
}
export interface Daemon {
  readonly origin: string; readonly managementToken: string; readonly closed: Promise<void>;
  close(explicit?: boolean): Promise<void>;
}
const openSchema = z.object({ cwd: z.string().min(1), packs: z.array(z.object({ packId: z.string().min(1), directory: z.string().min(1),
  anchorDirectory:z.string().min(1).optional(),sourceBinding:z.enum(['project','shared']).optional() }).strict()).max(32).default([]) }).strict();
const scopeSchema = z.object({ projectId: z.string(), taskId: z.string(), runId: z.string(), workspaceId: z.string(),
  role: z.enum(['Worker', 'Librarian']), accessMode: z.literal('read_only') }).strict();


export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  if (!Number.isFinite(options.idleMs ?? 900000) || (options.idleMs ?? 900000) < 100) throw new Error('INVALID_IDLE_TIMEOUT');
  await privateDirectory(options.dataDir);
  const dataDir = realpathSync(options.dataDir), shutdownPath = join(dataDir, 'explicit_shutdown');
  if (options.automatic && existsSync(shutdownPath)) throw new Error('DAEMON_UNAVAILABLE');
  const lock = await acquireDataDir(options.nativeBinary, dataDir);
  let store: RuntimeStore | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    if (options.automatic && existsSync(shutdownPath)) throw new Error('DAEMON_UNAVAILABLE');
    if (!options.automatic) rmSync(shutdownPath, { force: true });
    for (const name of ['workspace.db', 'workspace.db-wal', 'workspace.db-shm', 'project-mounts.json', 'mount-confirmations.json'])
      requireRegularFile(join(dataDir, name));
    store = new RuntimeStore(join(dataDir, 'workspace.db'));
    const ledger = store, projects = new Projects(ledger, dataDir), credentials = new Credentials();
    const taskCredentials=new Map<string,{token:string;env:Readonly<Record<string,string>>}>();
    const executionEnvironment=(id:string)=>({...process.env,...taskCredentials.get(id)?.env});
    const observations=(projectId:string,cwd:string,query='')=>executionObservations(ledger,projectId,cwd,query,executionEnvironment);
    let origin = '', closing: Promise<void> | undefined, lastActivity = Date.now(), tray = false, pending = 0;
    let resolveClosed!: () => void;
    const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
    const sockets = new Map<WebSocket, { alive: boolean; management: boolean }>();
    const ws = new WebSocketServer({ noServer: true, maxPayload: 65536, handleProtocols: protocols => protocols.has('vane') ? 'vane' : false });
    const checkScope = (scope: SessionScope): void => {
      const task = ledger.getTask(scope.taskId), run = ledger.getRun(scope.runId);
      if (!task || !run || task.projectId !== scope.projectId || run.taskId !== task.id || run.identity.workspaceId !== scope.workspaceId
        || (scope.role === 'Librarian') !== (task.kind === 'kb_maintenance')) throw new Error('FORBIDDEN');
      if(task.requirementRevision!==undefined&&(!task.dispatch||!sameExecutionIdentity(task.dispatch.identity,run.identity)||task.requirementRevision!==run.identity.requirementRevision))throw new Error('FORBIDDEN');
      projects.require(scope.projectId);
    };
    const projectAccess = (principal: Principal, projectId: string, args: Record<string, unknown> = {}): void => {
      if (principal.kind === 'session') {
        checkScope(principal.scope);
        if (projectId !== principal.scope.projectId) throw new Error('FORBIDDEN');
        for (const key of ['taskId', 'runId', 'role', 'accessMode', 'workspaceId'] as const)
          if (args[key] !== undefined && args[key] !== principal.scope[key]) throw new Error('FORBIDDEN');
      }
      projects.require(projectId);
    };
    const sourceCwd = (principal:Principal, projectId:string) => principal.kind==='management'
      ? realpathSync(projects.require(projectId).cwd) : realpathSync(ledger.getTask(principal.scope.taskId)!.cwd);
    const invoke = async (principal: Principal, name: string, args: Record<string, unknown>) => {
      const projectId = z.string().parse(args.projectId); projectAccess(principal, projectId, args);
      if(name==='propose_knowledge_patch'||name==='flag_observation'){
        const {projectId:_project,...input}=args;void _project;
        if(name==='flag_observation'){const value=observationSchema.parse(input);proposalAccess(principal,value.identity);return proposals.observe(projectId,value.taskId,value.identity,value.note,value);}
        const value=proposalSchema.parse(input);proposalAccess(principal,value.identity);return proposals.propose({projectId,...value});
      }
      const cwd=sourceCwd(principal,projectId), index=projects.index(projectId,cwd);
      if (name === 'preview_context') {
        const {projectId: _project,mode:_mode,...input}=args;void _project;void _mode;
        return previewContext(index,cwd,principal,input,()=>observations(projectId,cwd));
      }
      const query = z.string().max(512).parse(args.query ?? ''), mode = z.enum(['default', 'inspect']).parse(args.mode ?? 'default');
      if (name === 'search_knowledge') {const scope=knowledgeScopeSchema.optional().parse(args.scope);return index.search(query, { mode,...(scope?{scope:{...(scope.paths?{paths:scope.paths}:{}),...(scope.tools?{tools:scope.tools}:{}),...(scope.error===undefined?{}:{error:scope.error})}}: {}) });}
      if (name === 'lookup_facts') return {...index.lookup_facts(query, { mode }),executionObservations:observations(projectId,cwd,query).filter(item=>mode==='inspect'||item.state==='fresh')};
      throw new Error('FORBIDDEN');
    };
    const notify = () => { for (const [socket, state] of sockets) if (state.management && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'projects_changed' })); };
    const registry=new RunnerRegistry(ledger);
    const sessions=new SessionManager(ledger,registry,(runner,task)=>{
      if(runner.driverType==='replay')return new ReplayDriver(runner.command[0]
        ? JSON.parse(readFileSync(runner.command[0],'utf8')) as ReplayStep[] : []);
      if(runner.driverType==='codex_app_server')return new CodexAppServerDriver({command:runner.command[0]??'codex',
        args:runner.command.length>1?runner.command.slice(1):['app-server'],sandbox:'read-only',approvalPolicy:'never',
        env:taskCredentials.get(task.id)?.env??{},
        vaneMcp:{url:`${origin}/mcp`,bearerTokenEnvironment:'VANE_SESSION_TOKEN',bridge:{command:process.execPath,
          args:import.meta.url.endsWith('.ts')?['--import',new URL('../../../node_modules/tsx/dist/loader.mjs',import.meta.url).href,fileURLToPath(new URL('./bridge.ts',import.meta.url))]:[fileURLToPath(new URL('./bridge.js',import.meta.url))],
          env:taskCredentials.get(task.id)?.env??{}}},
        ...(runner.defaultModel?{model:runner.defaultModel}:{})});
      throw new Error('DRIVER_UNAVAILABLE');
    });
    const tasks=new TaskService(ledger,sessions,randomUUID(),async task=>{
      const scope:SessionScope={projectId:task.projectId,taskId:task.id,runId:task.dispatch!.identity.runId,workspaceId:task.workspace.id,role:task.kind==='kb_maintenance'?'Librarian':'Worker',accessMode:'read_only'};
      if(ledger.getRunner(task.runnerId)?.driverType==='codex_app_server'){
        const previous=taskCredentials.get(task.id),token=previous?.token??credentials.issue(scope);if(previous)credentials.update(token,scope);
        taskCredentials.set(task.id,{token,env:{VANE_DATA_DIR:dataDir,VANE_SESSION_TOKEN:token}});
      }else taskCredentials.delete(task.id);
      const context=await previewContext(projects.index(task.projectId,task.workspace.sourceCwd),task.workspace.sourceCwd,
        {kind:'session',scope},{...task.knowledge,goal:task.goal},()=>observations(task.projectId,task.cwd));
      return {prompt:JSON.stringify({goal:task.goal,acceptance:task.acceptance,context:context.tiers,
        toolCallContext:{projectId:task.projectId,taskId:task.id,identity:task.dispatch!.identity},
        workspace:task.workspace,executionCwd:task.cwd,handoff:task.handoff,frozenPaths:task.frozenPaths??[],frozenPathsProtection:'prompt_only',
        receiptFormat:'Return conclusions, evidence, unresolved questions and artifact paths.'}),
        evidence:{actual:context.actual,contextDigest:context.vaneSha256,source:'substrate',verification:'source_snapshot',basis:optionalExecutionBasis(task.cwd,executionEnvironment(task.id))}};
    },notify,async(task,event,evidence)=>recordObservation(ledger,task,event,(evidence as {basis:ExecutionBasis}).basis,executionEnvironment(task.id)),task=>{
      const current=observations(task.projectId,task.cwd);
      return {...task.handoff,verified:task.handoff.verified.map(item=>{
        if(!item||typeof item!=='object'||!('kind' in item)||item.kind!=='execution_observation')return item;
        const receipt=item as ExecutionObservation;
        return current.find(value=>value.runId===receipt.runId&&value.commandId===receipt.commandId)??{...receipt,state:'unknown'};
      })};
    });
    const proposals=new ProposalService(ledger,join(dataDir,'knowledge-artifacts'),(projectId,packId)=>projects.writablePack(projectId,packId),
      root=>acquireTarget(options.nativeBinary,root),async(proposal,approval)=>{
        if(proposal.targetKind&&proposal.targetKind!=='knowledge'){await projects.indexInitialization(proposal);return;}
        projects.approveKnowledge(proposal.projectId,proposal.taskId,proposal.packId,proposal.path,proposal.content,approval.approvalRequestId,proposal.appliesTo);
      },notify,proposal=>projects.hasPendingLegacyWrite(proposal));
    const proposalAccess=(principal:Principal,identity:{runId:string;workspaceId:string})=>{
      if(principal.kind==='session'&&(identity.runId!==principal.scope.runId||identity.workspaceId!==principal.scope.workspaceId))throw new Error('FORBIDDEN');
    };
    const server = createServer((request, response) => {
      pending++; lastActivity = Date.now(); response.once('close', () => { pending--; lastActivity = Date.now(); });
      void (async () => {
        if (closing) throw new Error('DAEMON_UNAVAILABLE');
        boundary(request, origin);
        const url = new URL(request.url ?? '/', origin), method = request.method ?? 'GET';
        if(serveStatic(response,url,method,options.staticDirectory))return;
        const principal = credentials.authenticate(bearer(request));
        if (principal.kind === 'session') checkScope(principal.scope);
        if (url.pathname === '/mcp') { await mcpRequest(request, response, (name, args) => invoke(principal, name, args), method === 'POST' ? await body(request) : undefined); return; }
        if(await taskRoutes({request,response,url,method,principal,credentials,dataDir,tasks,registry,projects}))return;
        if(await proposalRoutes({request,response,url,method,principal,credentials,ledger,projects,proposals,projectAccess,proposalAccess}))return;
        if (url.pathname === '/api/status' && method === 'GET') {
          credentials.managementOnly(principal); json(response, 200, { instanceId, storage: ledger.diagnostics(), projects: ledger.listProjects(), lifecycle: { tray, activeUi: [...sockets.values()].filter(s=>s.management).length, idleMs: options.idleMs ?? 900000 } }); return;
        }
        if (url.pathname === '/api/projects' && method === 'GET') {
          json(response, 200, principal.kind === 'management' ? ledger.listProjects() : [projects.require(principal.scope.projectId)]); return;
        }
        if (url.pathname === '/api/projects' && method === 'POST') {
          credentials.managementOnly(principal); const input = openSchema.parse(await body(request)); json(response, 201, await projects.open(input.cwd, input.packs)); notify(); return;
        }
        if (url.pathname === '/api/session-credentials' && method === 'POST') {
          credentials.managementOnly(principal); const scope = scopeSchema.parse(await body(request)); checkScope(scope);
          json(response, 201, { token: credentials.issue(scope), scope }); return;
        }
        if (url.pathname === '/api/lifecycle' && method === 'POST') {
          credentials.managementOnly(principal); const input = z.object({ tray: z.boolean() }).strict().parse(await body(request)); tray = input.tray; json(response, 200, { tray }); return;
        }
        if (url.pathname === '/api/mcp-transport' && method === 'POST') {
          credentials.managementOnly(principal);
          const capability=z.enum(['supported','unsupported','unknown']);
          const input=z.object({streamableHttp:capability,stdio:capability}).strict().parse(await body(request));
          const transport=selectMcpTransport(input);
          json(response,200,{transport,endpoint:transport==='streamable_http'?`${origin}/mcp`:null,
            bridge:transport==='stdio_bridge'?{package:'@vane/daemon',script:'bridge',credentialEnvironment:'VANE_SESSION_TOKEN'}:null});return;
        }
        if (url.pathname === '/api/shutdown' && method === 'POST') {
          credentials.managementOnly(principal); json(response, 200, { status: 'shutting_down' }); setImmediate(() => { void close(true); }); return;
        }
        const match = /^\/api\/projects\/([^/]+)\/(preflight|doctor|search|facts|context|mounts|approvals)$/.exec(url.pathname);
        if (match) {
          const projectId = decodeURIComponent(match[1]!); projectAccess(principal, projectId, Object.fromEntries(url.searchParams));
          const project = projects.require(projectId), cwd=sourceCwd(principal,projectId);
          if (match[2] === 'approvals') { credentials.managementOnly(principal);json(response,200,proposals.list(projectId));return; }
          if (match[2] === 'mounts') {
            credentials.managementOnly(principal);
            if (method === 'GET') json(response,200,projects.previewMounts(projectId));
            else if (method === 'POST') {
              const input=z.object({packId:z.string().min(1),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await body(request));
              json(response,200,projects.confirmMount(projectId,input.packId,input.sha256)); notify();
            } else throw new Error('METHOD_NOT_ALLOWED');
            return;
          }
          if (match[2] === 'context' && method === 'POST') {
            const input=await body(request);if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INVALID_REQUEST');
            projectAccess(principal,projectId,input as Record<string,unknown>);
            json(response,200,await previewContext(projects.index(projectId,cwd),cwd,principal,input,()=>observations(projectId,cwd)));return;
          }
          if (method !== 'GET') throw new Error('METHOD_NOT_ALLOWED');
          if (match[2] === 'preflight') { json(response, 200, await discoverProject(cwd)); return; }
          if (match[2] === 'doctor') { credentials.managementOnly(principal); json(response, 200, await diagnose(project.cwd)); return; }
          json(response, 200, await invoke(principal, match[2] === 'search' ? 'search_knowledge' : 'lookup_facts',
            { projectId, query: url.searchParams.get('query') ?? '', mode: url.searchParams.get('mode') ?? 'default',
              ...(match[2]==='search'?{scope:{paths:url.searchParams.getAll('paths'),tools:url.searchParams.getAll('tools'),...(url.searchParams.has('error')?{error:url.searchParams.get('error')!}:{})}}:{}) })); return;
        }
        throw new Error('NOT_FOUND');
      })().catch((error: unknown) => requestError(response,error));
    });
    server.requestTimeout = 15000; server.headersTimeout = 10000;
    server.on('upgrade', (request, socket, head) => {
      try {
        if (closing) throw new Error('DAEMON_UNAVAILABLE');
        boundary(request, origin); if (request.url !== '/ws') throw new Error('FORBIDDEN');
        const protocols = request.headers['sec-websocket-protocol']?.split(',').map(p=>p.trim()) ?? [];
        const token = request.headers.authorization ? bearer(request) : protocols.find(p=>p.startsWith('vane-auth.'))?.slice(10) ?? '';
        const principal = credentials.authenticate(token); if (principal.kind === 'session') checkScope(principal.scope);
        ws.handleUpgrade(request, socket, head, connection => {
          sockets.set(connection, { alive: true, management: principal.kind === 'management' }); lastActivity = Date.now();
          connection.on('error', () => {}); connection.on('pong', () => { const state = sockets.get(connection); if(state) state.alive = true; });
          connection.on('close', () => { sockets.delete(connection); lastActivity = Date.now(); });
          connection.send(JSON.stringify({ type: 'connected', instanceId }));
        });
      } catch { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); }
    });
    const instanceId = randomUUID();
    const timers: {heartbeat?:ReturnType<typeof setInterval>;idle?:ReturnType<typeof setInterval>} = {};
    function close(explicit = false): Promise<void> {
      return closing ??= (async () => {
        clearInterval(timers.heartbeat); clearInterval(timers.idle);
        let markerError: unknown;
        try { if (explicit) writePrivate(dataDir, 'explicit_shutdown', { at: new Date().toISOString() }); }
        catch (error) { markerError = error; }
        for (const socket of sockets.keys()) socket.terminate(); ws.close();
        try {
          await new Promise<void>(resolve => { server.close(()=>resolve()); server.closeAllConnections(); });
          try { await tasks.close(); } finally { try { projects.close(); } finally { ledger.close(); } }
          if (origin) rmSync(join(dataDir, 'daemon.json'), { force: true });
        } finally { try { await lock.release(); } finally { resolveClosed(); } }
        if (markerError) throw new Error('SHUTDOWN_MARKER_FAILED');
      })();
    }
    cleanup = () => close();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? 0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('DAEMON_LISTEN_FAILED');
    origin = `http://127.0.0.1:${address.port}`;
    writePrivate(dataDir, 'daemon.json', { origin, managementToken: credentials.management, instanceId, pid: process.pid });
    timers.heartbeat = setInterval(() => { for (const [socket, state] of sockets) { if (!state.alive) { socket.terminate(); continue; } state.alive = false; socket.ping(); } }, 1000);
    timers.idle = setInterval(() => {
      const active = tray || pending > 0 || [...sockets.values()].some(s=>s.management) || ledger.listRuns().some(run=>isExecutingRun(run.status));
      if (active) lastActivity = Date.now(); else if (Date.now()-lastActivity >= (options.idleMs ?? 900000)) void close();
    }, Math.min(1000, options.idleMs ?? 900000));
    lock.onLost(() => { void close(); });
    if (closing) { await closing; throw new Error('NATIVE_LOCK_LOST'); }
    return { origin, managementToken: credentials.management, closed, close };
  } catch (error) {
    if (cleanup) await cleanup(); else { store?.close(); await lock.release(); }
    throw error;
  }
}
