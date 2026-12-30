import { client, type McpServer } from '@agentclientprotocol/sdk/unstable';
import type { SessionRequest } from '../../driver/contracts.js';
import { ManagedDriver, freeze, object, type DriverConnection, type DriverTurn, type VaneMcpOptions } from '../shared.js';
import { StdioTransport, snapshotOptions, type StdioOptions } from '../stdio/transport.js';
import { addUsage, count, tokenUsage, UsageLedger } from '../usage.js';
import type { TokenUsage } from '../../driver/contracts.js';

/** ACP v1 client. Commands are injected; no provider wrapper or global config policy. */
type ReadonlyDeep<T> = T extends object ? { readonly [K in keyof T]: ReadonlyDeep<T[K]> } : T;
export interface AcpDriverOptions extends StdioOptions {
  readonly mcpServers?: readonly ReadonlyDeep<McpServer>[];
  readonly vaneMcp?: VaneMcpOptions;
}
export class AcpDriver extends ManagedDriver {
  private readonly options: AcpDriverOptions;
  constructor(options: AcpDriverOptions) { super(); this.options = freeze(snapshotOptions({ ...options,
    ...(options.mcpServers ? { mcpServers: structuredClone(options.mcpServers) } : {}),
    ...(options.vaneMcp ? { vaneMcp: structuredClone(options.vaneMcp) } : {}) })); }
  protected async connect(request: SessionRequest): Promise<DriverConnection> {
    const transport = new StdioTransport(this.options, request.cwd);
    let current: DriverTurn | undefined;
    let externalId: string | undefined;
    const ledger = new UsageLedger();
    let base: TokenUsage | undefined;
    let nativeCumulative = false;
    let nextPermission = 0;
    const usage = (raw: unknown) => {
      const lastCall = tokenUsage(raw, true);
      if (!lastCall || !current?.active) return;
      if (!nativeCumulative) ledger.record(addUsage(base, lastCall));
      current.emit({ type: 'usage', ...(ledger.lifetime ? { lifetime: ledger.lifetime } : {}), lastCall });
    };
    const connection = client().onNotification('session/update', ({ params }) => {
      try {
      if (!current?.active) return;
      if (params.sessionId !== externalId) { current.emit({ type: 'provider_audit', reason: 'stale_event', method: 'session/update' }); return; }
      const update = params.update;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') current.emit({ type: 'text_delta', text: update.content.text });
      if (update.sessionUpdate === 'usage_update') {
        const contextTokens = count(update.used), contextWindowTokens = count(update.size);
        const cumulative = tokenUsage(update.cumulativeUsage, true);
        if (cumulative) { ledger.record(cumulative); nativeCumulative = true; }
        current.emit({ type: 'usage', ...(ledger.lifetime ? { lifetime: ledger.lifetime } : {}), ...(contextTokens !== undefined ? { currentContextTokens: contextTokens, contextTokens } : {}), ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}) });
        const extension = update._meta?.antigravity;
        if (extension && typeof extension === 'object') usage(object(extension).turnUsage);
      }
      if (update.sessionUpdate === 'compaction_update' && update.status === 'completed') current.emit({ type: 'provider_compaction', reason: 'compaction' });
      } catch { current?.end('failed', 'invalid_provider_event'); void transport.close().catch(() => {}); }
    }).onRequest('session/request_permission', async ({ params }) => {
      const turn = current;
      if (!turn?.active || params.sessionId !== externalId) {
        turn?.emit({ type: 'provider_audit', reason: 'stale_event', method: 'session/request_permission' });
        return { outcome: { outcome: 'cancelled' } };
      }
      const allow = params.options.find((option) => option.kind === 'allow_once');
      const reject = params.options.find((option) => option.kind === 'reject_once');
      const decision = await turn.permission({ requestId: `permission-${++nextPermission}`,kind:'unknown',description: 'Agent requests permission to execute a command.' });
      if (decision === 'allow' && allow && turn.active && current === turn) return { outcome: { outcome: 'selected', optionId: allow.optionId } };
      turn.end('failed', 'permission_denied');
      return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } };
    }).connect(transport.stream);
    const call = async <T>(operation: Promise<T>, timeoutMs = this.options.timeoutMs ?? 45_000): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      try { return await Promise.race([operation, transport.failure.then(() => { throw new Error('transport_failed'); }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('request_timeout')), timeoutMs); })]); }
      catch { throw new Error('acp_request_failed'); }
      finally { clearTimeout(timer); }
    };
    try {
      const initialized = await call(connection.agent.request('initialize', { protocolVersion: 1, clientInfo: { name: 'vane_agent_gateway', version: '0.1.0' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }));
      if (initialized.protocolVersion !== 1) throw new Error('unsupported_protocol_version');
      const mcpServers = structuredClone(this.options.mcpServers ?? []) as McpServer[];
      if (this.options.vaneMcp) {
        const vane = this.options.vaneMcp;
        const environment={...process.env,...this.options.env,...vane.bridge.env};
        const token=vane.bearerTokenEnvironment?environment[vane.bearerTokenEnvironment]:undefined;
        if(vane.bearerTokenEnvironment&&!token)throw new Error('mcp_authentication_missing');
        mcpServers.push(initialized.agentCapabilities?.mcpCapabilities?.http
          ? { name: 'vane', type: 'http', url: vane.url, headers: token?[{name:'Authorization',value:`Bearer ${token}`}]:[] }
          : { name: 'vane', command: vane.bridge.command, args: [...(vane.bridge.args ?? [])],
            env:Object.entries(vane.bridge.env??{}).map(([name,value])=>({name,value})) });
      }
      for (const server of mcpServers) {
        if ('type' in server && server.type === 'http' && !initialized.agentCapabilities?.mcpCapabilities?.http) throw new Error('mcp_transport_unsupported');
        if ('type' in server && server.type === 'sse' && !initialized.agentCapabilities?.mcpCapabilities?.sse) throw new Error('mcp_transport_unsupported');
      }
      const created = await call(connection.agent.request('session/new', { cwd: request.cwd, mcpServers }));
      externalId = created.sessionId;
      if (!externalId) throw new Error('missing_session_id');
      const sessionId = externalId;
      let closing: Promise<void> | undefined;
      return {
        ...(transport.ownedRuntime?{ownedRuntime:transport.ownedRuntime}:{}),
        externalId: sessionId,
        resume: async () => {
          if (initialized.agentCapabilities?.sessionCapabilities?.resume) await call(connection.agent.request('session/resume', { sessionId, cwd: request.cwd, mcpServers }));
          else if (initialized.agentCapabilities?.loadSession) await call(connection.agent.request('session/load', { sessionId, cwd: request.cwd, mcpServers }));
          else throw new Error('resume_unsupported');
        },
        close: () => closing ??= (async () => {
          try { if (initialized.agentCapabilities?.sessionCapabilities?.close) await call(connection.agent.request('session/close', { sessionId }), 1000); }
          catch { /* Local process cleanup also supports providers without close. */ }
          finally { connection.close(); await transport.close(); }
        })().catch(error => { closing = undefined; throw error; }),
        interrupt: async () => { await call(connection.agent.notify('session/cancel', { sessionId })); },
        run: async (turn) => {
          current = turn;
          base = ledger.lifetime;
          nativeCumulative = false;
          const result = await call(connection.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: [turn.request.prompt, turn.request.handoff].filter(Boolean).join('\n\n') }] }));
          usage((result as unknown as Record<string, unknown>).usage);
          turn.end(result.stopReason === 'end_turn' ? 'completed' : result.stopReason === 'cancelled' ? 'interrupted' : 'failed', result.stopReason === 'end_turn' ? undefined : result.stopReason);
        },
      };
    } catch (error) { connection.close(); await transport.close(); throw error; }
  }
}
