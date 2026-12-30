import { ManagedDriver, object, type DriverConnection, type DriverTurn, type VaneMcpOptions } from '../shared.js';
import type { SessionRequest } from '../../driver/contracts.js';
import { snapshotOptions, type StdioOptions, type WireMessage } from '../stdio/transport.js';
import { CodexRpc } from './rpc.js';
import { count, tokenUsage, UsageLedger } from '../usage.js';

export interface CodexDriverOptions extends StdioOptions {
  readonly ephemeral?: boolean;
  readonly model?: string;
  readonly sandbox?: 'read-only' | 'workspace-write';
  readonly approvalPolicy?: 'never' | 'on-request';
  readonly vaneMcp?: VaneMcpOptions;
  /** Per-thread override only. There is no global registration fallback. */
  readonly mcpServers?: Readonly<Record<string, { readonly command: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> }>>;
}
export class CodexAppServerDriver extends ManagedDriver {
  private readonly options: CodexDriverOptions;
  constructor(options: CodexDriverOptions) {
    super();
    this.options = snapshotOptions({ ...options, ...(options.vaneMcp ? { vaneMcp: structuredClone(options.vaneMcp) } : {}), ...(options.mcpServers ? { mcpServers: Object.freeze(Object.fromEntries(Object.entries(options.mcpServers).map(([name, server]) => [name, snapshotOptions(server)]))) } : {}) });
  }
  protected async connect(request: SessionRequest): Promise<DriverConnection> {
    const rpc = new CodexRpc(this.options, request.cwd);
    try {
      const initialized = object(await rpc.request('initialize', { clientInfo: { name: 'vane_agent_gateway', version: '0.1.0' }, capabilities: { experimentalApi: true } }));
      await rpc.transport.send({ method: 'initialized' });
      const mcpServers: Record<string, unknown> = { ...this.options.mcpServers };
      if (this.options.vaneMcp) {
        const vane = this.options.vaneMcp;
        const capabilities = initialized.mcpCapabilities;
        mcpServers.vane = capabilities && typeof capabilities === 'object' && 'http' in capabilities && capabilities.http === true
          ? { url: vane.url,...(vane.bearerTokenEnvironment?{bearer_token_env_var:vane.bearerTokenEnvironment}:{}) }
          : { command: vane.bridge.command, args: [...(vane.bridge.args ?? [])],...(vane.bridge.env?{env:vane.bridge.env}:{}) };
      }
      const settings = { cwd: request.cwd, sandbox: this.options.sandbox ?? 'read-only', approvalPolicy: this.options.approvalPolicy ?? 'never',
        ...(this.options.model ? { model: this.options.model } : {}), ...(Object.keys(mcpServers).length ? { config: { mcp_servers: mcpServers } } : {}) };
      const started = object(await rpc.request('thread/start', { ...settings, ...(this.options.ephemeral !== undefined ? { ephemeral: this.options.ephemeral } : {}) }));
      const externalId = object(started.thread).id;
      if (typeof externalId !== 'string' || !externalId) throw new Error('missing_session_id');
      let current: DriverTurn | undefined;
      const ledger = new UsageLedger();
      let complete: (() => void) | undefined;
      let nextPermission = 0;
      const approvals = new Map<unknown, Promise<unknown>>();
      const early: WireMessage[] = [];
      const onMessage = (message: WireMessage) => {
        const command = message.method === 'item/commandExecution/requestApproval';
        const file = message.method === 'item/fileChange/requestApproval';
        if ('id' in message && !command && !file) {
          void rpc.transport.send({ id: message.id, error: { code: -32601, message: 'Unsupported server request' } }).catch(() => {});
          return;
        }
        if (current?.active && !current.nativeId) { early.push(message); return; }
        if ('id' in message) {
          const params = object(message.params);
          let response = approvals.get(message.id);
          if (!response) {
            const turn = current;
            response = (async () => {
              if (!turn?.active || params.threadId !== externalId || params.turnId !== turn.nativeId) {
                turn?.emit({ type: 'provider_audit', reason: 'stale_event', method: 'approval_request' });
                return { decision: 'decline' };
              }
              const allowAvailable = !Array.isArray(params.availableDecisions) || params.availableDecisions.includes('accept');
              const decision = await turn.permission({ requestId: `permission-${++nextPermission}`,kind:command?'command':'file_change',description: command ? 'Agent requests permission to execute a command.' : 'Agent requests permission to change files.' });
              const allowed = decision === 'allow' && turn.active && current === turn && allowAvailable;
              if (!allowed) { turn.end('failed', 'permission_denied'); complete?.(); }
              return { decision: allowed ? 'accept' : 'decline' };
            })();
            approvals.set(message.id, response);
          }
          void response.then((result) => rpc.transport.send({ id: message.id, result })).catch(() => {});
          return;
        }
        if (!current?.active) return;
        if (!['thread/tokenUsage/updated', 'thread/compacted', 'item/completed', 'item/agentMessage/delta', 'turn/completed'].includes(String(message.method))) {
          current.emit({ type: 'provider_audit', reason: 'unknown_event', method: String(message.method) }); return;
        }
        const params = object(message.params);
        if (params.threadId !== externalId || (params.turnId !== undefined && params.turnId !== current.nativeId)) {
          current.emit({ type: 'provider_audit', reason: 'stale_event', method: String(message.method) }); return;
        }
        if (message.method === 'thread/tokenUsage/updated') {
          const raw = object(params.tokenUsage);
          const lifetime = tokenUsage(raw.total), lastCall = tokenUsage(raw.last), contextWindowTokens = count(raw.modelContextWindow);
          if (lifetime) { ledger.record(lifetime); current.emit({ type: 'usage', lifetime, ...(lastCall ? { lastCall } : {}), ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}) }); }
        }
        if (message.method === 'thread/compacted' || (message.method === 'item/completed' && object(params.item).type === 'contextCompaction')) current.emit({ type: 'provider_compaction', reason: 'compaction' });
        if(message.method==='item/completed'&&object(params.item).type==='commandExecution'){
          const item=object(params.item);
          if(params.turnId!==current.nativeId||typeof item.id!=='string'||typeof item.command!=='string'||typeof item.cwd!=='string'
            ||typeof item.aggregatedOutput!=='string'||!(item.exitCode===null||Number.isSafeInteger(item.exitCode))
            ||item.command.length>16000||item.aggregatedOutput.length>64000||/password|secret|bearer|api[_-]?key|token\s*=/i.test(item.command)){
            current.emit({type:'provider_audit',reason:'unknown_event',method:'command_observation_unusable'});
          }else current.emit({type:'command_completed',commandId:item.id,command:item.command,cwd:item.cwd,exitCode:item.exitCode as number|null,output:item.aggregatedOutput});
        }
        if (message.method === 'item/agentMessage/delta' && params.turnId === current.nativeId && typeof params.delta === 'string') current.emit({ type: 'text_delta', text: params.delta });
        if (message.method === 'turn/completed' && object(params.turn).id === current.nativeId) {
          const status = object(params.turn).status;
          current.end(status === 'completed' ? 'completed' : status === 'interrupted' ? 'interrupted' : 'failed'); complete?.();
        }
      };
      rpc.onMessage = (message) => { try { onMessage(message); } catch { current?.end('failed', 'invalid_provider_event'); complete?.(); void rpc.transport.close().catch(() => {}); } };
      let closing: Promise<void> | undefined;
      return {
        ...(rpc.transport.ownedRuntime?{ownedRuntime:rpc.transport.ownedRuntime}:{}),
        externalId,
        resume: async () => {
          const result = object(await rpc.request('thread/resume', { ...settings, threadId: externalId }));
          if (object(result.thread).id !== externalId) throw new Error('session_binding_mismatch');
        },
        close: () => closing ??= (async () => { try { await rpc.request('thread/unsubscribe', { threadId: externalId }, 1000); } catch { /* Process cleanup is the final lifecycle fence. */ } finally { await rpc.transport.close(); } })().catch(error => { closing = undefined; throw error; }),
        interrupt: async (turn) => { if (turn.nativeId) { try { await rpc.request('turn/interrupt', { threadId: externalId, turnId: turn.nativeId }, 1000); } catch { /* Forced cleanup follows cancellation. */ } } },
        run: async (turn) => {
          current = turn;
          approvals.clear();
          early.length = 0;
          const finished = new Promise<void>((resolve) => { complete = resolve; });
          const result = object(await rpc.request('turn/start', { threadId: externalId, input: [{ type: 'text', text: [turn.request.prompt, turn.request.handoff].filter(Boolean).join('\n\n'), textElements: [] }] }));
          const nativeId = object(result.turn).id;
          if (typeof nativeId !== 'string') throw new Error('missing_turn_id');
          turn.nativeId = nativeId;
          for (const message of early.splice(0)) rpc.onMessage(message);
          let timer: NodeJS.Timeout | undefined;
          try { await Promise.race([finished, rpc.transport.failure.then(() => { throw new Error('disconnected'); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('turn_timeout')), this.options.timeoutMs ?? 45_000); })]); }
          finally { clearTimeout(timer); }
        },
      };
    } catch (error) { await rpc.transport.close(); throw error; }
  }
}
