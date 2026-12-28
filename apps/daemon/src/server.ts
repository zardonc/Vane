import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { RuntimeStore } from '@vane/orchestrator';
import { z } from 'zod';
import { discoverProject } from '@vane/knowledge-factory';
import { acquireDataDir } from './native-lock.js';
import { privateDirectory, requireRegularFile, writePrivate } from './private-files.js';
import { bearer, boundary, Credentials, type Principal, type SessionScope } from './auth.js';
import { Projects } from './projects.js';
import { diagnose } from './doctor.js';
import { mcpRequest } from './mcp.js';
import { previewContext } from './context.js';
import {selectMcpTransport} from './transport.js';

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
    let origin = '', closing: Promise<void> | undefined, lastActivity = Date.now(), tray = false, pending = 0;
    let resolveClosed!: () => void;
    const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
    const sockets = new Map<WebSocket, { alive: boolean; management: boolean }>();
    const ws = new WebSocketServer({ noServer: true, maxPayload: 65536, handleProtocols: protocols => protocols.has('vane') ? 'vane' : false });
    const checkScope = (scope: SessionScope): void => {
      const task = ledger.getTask(scope.taskId), run = ledger.getRun(scope.runId);
      if (!task || !run || task.projectId !== scope.projectId || run.taskId !== task.id || run.identity.workspaceId !== scope.workspaceId
        || (scope.role === 'Librarian') !== (task.kind === 'kb_maintenance')) throw new Error('FORBIDDEN');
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
      const cwd=sourceCwd(principal,projectId), index=projects.index(projectId,cwd);
      if (name === 'preview_context') {
        const {projectId: _project,mode:_mode,...input}=args;void _project;void _mode;
        return previewContext(index,cwd,principal,input);
      }
      const query = z.string().max(512).parse(args.query ?? ''), mode = z.enum(['default', 'inspect']).parse(args.mode ?? 'default');
      if (name === 'search_knowledge') return index.search(query, { mode });
      if (name === 'lookup_facts') return index.lookup_facts(query, { mode });
      throw new Error('FORBIDDEN');
    };
    const notify = () => { for (const [socket, state] of sockets) if (state.management && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'projects_changed' })); };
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
          if (match[2] === 'approvals') { credentials.managementOnly(principal); throw new Error('APPROVAL_UNAVAILABLE'); }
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
            json(response,200,await previewContext(projects.index(projectId,cwd),cwd,principal,input));return;
          }
          if (method !== 'GET') throw new Error('METHOD_NOT_ALLOWED');
          if (match[2] === 'preflight') { json(response, 200, await discoverProject(cwd)); return; }
          if (match[2] === 'doctor') { credentials.managementOnly(principal); json(response, 200, await diagnose(project.cwd)); return; }
          json(response, 200, await invoke(principal, match[2] === 'search' ? 'search_knowledge' : 'lookup_facts',
            { projectId, query: url.searchParams.get('query') ?? '', mode: url.searchParams.get('mode') ?? 'default' })); return;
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
          try { projects.close(); } finally { ledger.close(); }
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
