import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {fileURLToPath} from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { RuntimeStore, RunnerRegistry, SessionManager, TaskService, ProposalService } from '@vane/orchestrator';
import { CodexAppServerDriver, ReplayDriver,sameExecutionIdentity, type ReplayStep,type ExecutionIdentity } from '@vane/agent-gateway';
import { z } from 'zod';
import { discoverProject } from '@vane/knowledge-factory';
import { acquireDataDir, acquireTarget } from './native-lock.js';
import { privateDirectory, requireRegularFile, writePrivate } from './private-files.js';
import { bearer, boundary, Credentials, type Principal, type SessionScope } from './auth.js';
import { Projects } from './projects.js';
import { diagnose } from './doctor.js';
import { mcpRequest } from './mcp.js';
import { previewContext } from './context.js';
import { taskKnowledgeSchema } from './context-input.js';
import {selectMcpTransport} from './transport.js';
import {identitySchema,proposalSchema,observationSchema,approvalSchema,knowledgeScopeSchema} from './request-schemas.js';
import {optionalExecutionBasis,recordObservation,executionObservations,type ExecutionBasis,type ExecutionObservation} from './execution-evidence.js';
import {initializationSchema,initializationProposal} from './initialization.js';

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
const createTaskSchema = z.object({ projectId: z.string(), runnerId: z.string(), goal: z.string().min(1).max(16000),
  knowledge:taskKnowledgeSchema.optional(),
  acceptance: z.array(z.string().max(4000)).max(32).default([]), kind: z.enum(['general','kb_maintenance']).default('general'),
  frozenPaths:z.array(z.string().min(1).max(512)).max(100).default([]),
  workspaceMode: z.enum(['read_only','external_proposal']).default('read_only'),
  completionPolicy: z.enum(['automatic','human_review']).default('automatic'),
  quotas: z.object({ turns:z.number().int().min(1).max(1000).optional(),wallClockMs:z.number().int().min(1).max(86400000).optional(),
    automaticContinuations:z.number().int().min(0).max(20).optional() }).strict().optional(),
  triggerMeta:z.record(z.string(),z.unknown()).nullable().optional(),dispatch:z.boolean().default(false),
  dispatchMode:z.enum(['single','batch','preempt']).default('single') }).strict();
async function body(request: IncomingMessage): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of request) { const bytes = Buffer.from(chunk as Uint8Array); size += bytes.length; if (size > 65536) throw new Error('REQUEST_TOO_LARGE'); chunks.push(bytes); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value));
}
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
      const managed=task as typeof task&{requirementRevision?:number;dispatch?:{identity:ExecutionIdentity}};
      if(managed.requirementRevision!==undefined&&(!managed.dispatch||!sameExecutionIdentity(managed.dispatch.identity,run.identity)||managed.requirementRevision!==run.identity.requirementRevision))throw new Error('FORBIDDEN');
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
        if (method === 'GET' && options.staticDirectory && (url.pathname === '/' || /^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname))) {
          const file = join(options.staticDirectory, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
          response.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html',
            'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws://127.0.0.1:*; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'" });
          response.end(readFileSync(file)); return;
        }
        const principal = credentials.authenticate(bearer(request));
        if (principal.kind === 'session') checkScope(principal.scope);
        if (url.pathname === '/mcp') { await mcpRequest(request, response, (name, args) => invoke(principal, name, args), method === 'POST' ? await body(request) : undefined); return; }
        if(url.pathname==='/api/tasks'){
          credentials.managementOnly(principal);
          if(method==='GET'){json(response,200,tasks.list().map(task=>tasks.view(task.id)));return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          const input=createTaskSchema.parse(await body(request)),project=projects.require(input.projectId),sourceCwd=realpathSync(project.cwd);
          const id=randomUUID(),cwd=input.workspaceMode==='read_only'?sourceCwd:join(dataDir,'proposals',id);
          if(input.workspaceMode==='external_proposal')mkdirSync(cwd,{recursive:true});
          const {knowledge,...taskInput}=input;
          const task=tasks.create({...taskInput,...(knowledge?{knowledge}:{}),id,cwd,sourceCwd,triggerMeta:input.triggerMeta??null,
            quotas:{turns:input.quotas?.turns??20,wallClockMs:input.quotas?.wallClockMs??300000,
              automaticContinuations:input.quotas?.automaticContinuations??2}});
          if(input.dispatch)tasks.dispatch(task.id,input.dispatchMode);
          json(response,201,tasks.view(task.id));return;
        }
        if(url.pathname==='/api/runners'){
          credentials.managementOnly(principal);
          if(method==='GET'){json(response,200,registry.list());return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          const input=z.object({id:z.string().min(1),name:z.string().min(1),driverType:z.enum(['replay','codex_app_server']),
            command:z.array(z.string()).default([]),maxConcurrency:z.number().int().min(1).max(32).default(1),
            contextPolicy:z.object({contextWindowTokens:z.number().int().min(1),maxSessionTurns:z.number().int().min(1).optional()}).strict()}).strict().parse(await body(request));
          json(response,201,registry.create({...input,contextPolicy:{contextWindowTokens:input.contextPolicy.contextWindowTokens,
            maxSessionTurns:input.contextPolicy.maxSessionTurns??20}}));return;
        }
        const taskRoute=/^\/api\/tasks\/([^/]+)(?:\/(dispatch|stop|answer|continue|review|budget|revise|reconcile))?$/.exec(url.pathname);
        if(taskRoute){
          credentials.managementOnly(principal);const id=decodeURIComponent(taskRoute[1]!);tasks.require(id);
          if(!taskRoute[2]&&method==='GET'){json(response,200,tasks.view(id));return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(taskRoute[2]==='dispatch'){const input=z.object({mode:z.enum(['single','batch','preempt']).default('single')}).strict().parse(await body(request));tasks.dispatch(id,input.mode);}
          if(taskRoute[2]==='stop'){const input=z.object({identity:identitySchema.optional()}).strict().parse(await body(request));
            if(tasks.require(id).dispatch?.phase!=='pending')identitySchema.parse(input.identity);await tasks.stop(id,input.identity);}
          if(taskRoute[2]==='answer'){const input=z.object({identity:identitySchema,requestId:z.string().min(1),decision:z.enum(['allow','deny'])}).strict().parse(await body(request));tasks.answer(id,input.identity,input.requestId,input.decision);}
          if(taskRoute[2]==='continue'){const input=z.object({identity:identitySchema,reason:z.string().min(1).max(4000),automatic:z.boolean().default(false)}).strict().parse(await body(request));tasks.continue(id,input.identity,input.reason,input.automatic);}
          if(taskRoute[2]==='review'){const input=z.object({identity:identitySchema,decision:z.enum(['accept','revise']),note:z.string().min(1).max(4000),recordObservation:z.boolean().default(false)}).strict().parse(await body(request));tasks.review(id,input.identity,input.decision,input.note,input.recordObservation);}
          if(taskRoute[2]==='budget'){const input=z.object({identity:identitySchema,reason:z.string().min(1).max(4000),turns:z.number().int().min(1).max(1000).optional(),
            wallClockMs:z.number().int().min(1).max(86400000).optional(),automaticContinuations:z.number().int().min(0).max(20).optional()}).strict().parse(await body(request));
            tasks.grantBudget(id,input.identity,input.reason,{...(input.turns===undefined?{}:{turns:input.turns}),
              ...(input.wallClockMs===undefined?{}:{wallClockMs:input.wallClockMs}),...(input.automaticContinuations===undefined?{}:{automaticContinuations:input.automaticContinuations})});}
          if(taskRoute[2]==='revise'){const input=z.object({identity:identitySchema,goal:z.string().min(1).max(16000),acceptance:z.array(z.string().max(4000)).max(32),runnerId:z.string().optional()}).strict().parse(await body(request));tasks.revise(id,input.identity,input.goal,input.acceptance,input.runnerId);}
          if(taskRoute[2]==='reconcile'){const input=z.object({identity:identitySchema}).strict().parse(await body(request));await tasks.reconcile(id,input.identity);}
          json(response,200,tasks.view(id));return;
        }
        const initialization=/^\/api\/projects\/([^/]+)\/initialization$/.exec(url.pathname);
        if(initialization){credentials.managementOnly(principal);const projectId=decodeURIComponent(initialization[1]!);projects.require(projectId);
          if(method==='GET'){json(response,200,{knowledgePack:false,fastCard:false,agentInstructions:false});return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          json(response,201,initializationProposal(projectId,initializationSchema.parse(await body(request)),projects,ledger,proposals));return;}
        const proposalProject=/^\/api\/projects\/([^/]+)\/(proposals|observations)$/.exec(url.pathname);
        if(proposalProject){
          const projectId=decodeURIComponent(proposalProject[1]!);projectAccess(principal,projectId);
          if(method==='GET'){json(response,200,proposalProject[2]==='proposals'?proposals.list(projectId):proposals.observations(projectId));return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(proposalProject[2]==='proposals'){const input=proposalSchema.parse(await body(request));projectAccess(principal,projectId,{taskId:input.taskId});proposalAccess(principal,input.identity);json(response,201,proposals.propose({projectId,...input}));}
          else {const input=observationSchema.parse(await body(request));projectAccess(principal,projectId,{taskId:input.taskId});proposalAccess(principal,input.identity);json(response,201,proposals.observe(projectId,input.taskId,input.identity,input.note,input));}
          return;
        }
        const proposalRoute=/^\/api\/proposals\/([^/]+)\/(approve|reject|conflict|preserve|rebase)$/.exec(url.pathname);
        if(proposalRoute){
          credentials.managementOnly(principal);const id=decodeURIComponent(proposalRoute[1]!);
          if(proposalRoute[2]==='conflict'&&method==='GET'){json(response,200,proposals.conflict(id));return;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(proposalRoute[2]==='approve'){json(response,200,await proposals.approve(id,approvalSchema.parse(await body(request))));}
          else if(proposalRoute[2]==='preserve'){const input=z.object({identity:identitySchema,targetDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await body(request));json(response,200,await proposals.preserveExternal(id,input.identity,input.targetDigest));}
          else if(proposalRoute[2]==='rebase'){const input=z.object({identity:identitySchema}).strict().parse(await body(request));json(response,201,proposals.rebase(id,input.identity));}
          else {const input=z.object({identity:identitySchema,note:z.string().min(1).max(8000)}).strict().parse(await body(request));json(response,200,proposals.reject(id,input.identity,input.note));}return;
        }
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
      })().catch((error: unknown) => {
        if (response.headersSent) { response.end(); return; }
        const code = error instanceof Error ? error.message : '';
        const safe = /^(UNAUTHORIZED|FORBIDDEN(?:_ORIGIN)?|PROJECT_NOT_FOUND|NOT_FOUND|METHOD_NOT_ALLOWED|APPROVAL_UNAVAILABLE|REQUEST_TOO_LARGE|CONTEXT_CHANGED_RETRY|DAEMON_UNAVAILABLE|MOUNT_CHANGED_RETRY)$/.test(code) ? code : 'INVALID_REQUEST';
        json(response, safe === 'UNAUTHORIZED' ? 401 : safe.startsWith('FORBIDDEN') ? 403 : safe.endsWith('NOT_FOUND') ? 404 : 400, { error: safe });
      });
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
      const active = tray || pending > 0 || [...sockets.values()].some(s=>s.management) || ledger.listRuns().some(run=>['starting','running','waiting_human'].includes(run.status));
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
