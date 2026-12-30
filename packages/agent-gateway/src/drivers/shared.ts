import { randomUUID } from 'node:crypto';
import { sameExecutionIdentity as sameIdentity,isExecutionIdentity } from '../driver/contracts.js';
import type { AgentDriver, AgentEventPayload, ExecutionIdentity, NormalizedAgentEvent, PermissionDecision, PermissionRequest, SessionHandle, SessionRequest, SteerResult, TurnHandle, TurnRequest } from '../driver/contracts.js';
import { freeze } from '../immutable.js';
export { freeze } from '../immutable.js';

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('unexpected_response');
  return value as Record<string, unknown>;
}
export interface VaneMcpOptions {
  readonly url: string;
  readonly bearerTokenEnvironment?:string;
  readonly bridge: { readonly command: string; readonly args?: readonly string[];readonly env?:Readonly<Record<string,string>> };
}
export class EventQueue implements AsyncIterable<NormalizedAgentEvent> {
  private values: NormalizedAgentEvent[] = [];
  private wake?: () => void;
  private ended = false;
  private consumed = false;
  push(event: NormalizedAgentEvent): void { if (!this.ended) { if (this.values.length >= 4096) throw new Error('event_limit'); this.values.push(event); this.wake?.(); } }
  end(): void { this.ended = true; this.wake?.(); }
  constructor(private readonly abandon: () => Promise<void>) {}
  async *[Symbol.asyncIterator](): AsyncGenerator<NormalizedAgentEvent> {
    if (this.consumed) throw new Error('stream_already_consumed');
    this.consumed = true;
    let completed = false;
    try {
      while (true) {
        const value = this.values.shift();
        if (value) { if (value.type === 'turn_completed') completed = true; yield value; }
        else if (this.ended) { completed = true; return; }
        else await new Promise<void>((resolve) => { this.wake = resolve; });
      }
    } finally { if (!completed) await this.abandon(); }
  }
}
export interface DriverConnection {
  readonly ownedRuntime?:import('../runtime/platform.js').OwnedRuntime;
  readonly externalId: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  run(turn: DriverTurn): Promise<void>;
  interrupt(turn: DriverTurn): Promise<void>;
}
export class DriverTurn {
  active = true;
  nativeId?: string;
  readonly request: TurnRequest;
  readonly handle: TurnHandle;
  private sequence = 0;
  private readonly queue: EventQueue;
  private cancel!: () => void;
  readonly canceled: Promise<PermissionDecision>;
  constructor(session: SessionHandle, request: TurnRequest, abandon: () => Promise<void>, private readonly finish: (status: string) => void) {
    if(!isExecutionIdentity(request.identity))throw new Error('EXECUTION_IDENTITY_REQUIRED');
    this.request = Object.freeze({ ...request, identity: Object.freeze({ ...request.identity }) });
    this.canceled = new Promise((resolve) => { this.cancel = () => resolve('deny'); });
    this.queue = new EventQueue(abandon);
    this.handle = Object.freeze({ sessionId: session.sessionId, identity: this.request.identity, events: this.queue });
  }
  emit(payload: AgentEventPayload): void {
    if (this.active) this.queue.push(freeze({ ...payload, identity: this.handle.identity, sessionId: this.handle.sessionId, sequence: ++this.sequence }));
  }
  end(status: 'completed' | 'failed' | 'interrupted', reason?: string): void {
    if (!this.active) return;
    this.emit({ type: 'turn_completed', status, ...(reason ? { reason } : {}) });
    this.active = false; this.cancel(); this.queue.end(); this.finish(status);
  }
  async permission(request: PermissionRequest): Promise<PermissionDecision> {
    if (!this.active) return 'deny';
    const safeRequest = Object.freeze({ ...request });
    this.emit({ type: 'permission_requested', request: safeRequest });
    const decision = await Promise.race([this.canceled,
      Promise.resolve().then(() => this.request.onPermission?.(safeRequest, this.handle.identity) ?? 'deny').catch(() => 'deny' as const)]);
    const normalized = decision === 'allow' && this.active ? 'allow' : 'deny';
    this.emit({ type: 'permission_resolved', requestId: request.requestId, decision: normalized });
    return normalized;
  }
}
interface DriverSession { readonly handle: SessionHandle; readonly request: SessionRequest; readonly connection: DriverConnection; status: 'idle' | 'active' | 'tainted' | 'closed'; turn?: DriverTurn }
export abstract class ManagedDriver implements AgentDriver {
  private readonly sessions = new Map<string, DriverSession>();
  private readonly turns = new WeakMap<TurnHandle, { session: DriverSession; turn: DriverTurn }>();
  protected abstract connect(request: SessionRequest): Promise<DriverConnection>;
  ownedRuntimeFor(handle:TurnHandle):import('../runtime/platform.js').OwnedRuntime|undefined {return this.turns.get(handle)?.session.connection.ownedRuntime;}
  async startSession(request: SessionRequest): Promise<SessionHandle> {
    const snapshot = Object.freeze({ ...request });
    const connection = await this.connect(snapshot);
    const handle = Object.freeze({ sessionId: randomUUID(), taskId: snapshot.taskId, runnerId: snapshot.runnerId, externalSessionId: connection.externalId });
    this.sessions.set(handle.sessionId, { handle, request: snapshot, connection, status: 'idle' });
    return handle;
  }
  private session(handle: SessionHandle): DriverSession {
    const session = this.sessions.get(handle.sessionId);
    if (session?.handle !== handle) throw new Error('unknown_session');
    return session;
  }
  async resumeSession(handle: SessionHandle, request: SessionRequest): Promise<SessionHandle> {
    const session = this.session(handle);
    if (session.status !== 'idle') throw new Error('session_not_reusable');
    if (handle.taskId !== request.taskId || handle.runnerId !== request.runnerId || session.request.cwd !== request.cwd) throw new Error('session_binding_mismatch');
    session.status = 'active';
    try { await session.connection.resume(); session.status = 'idle'; return handle; }
    catch (error) { session.status = 'tainted'; await session.connection.close(); throw error; }
  }
  async closeSession(handle: SessionHandle): Promise<void> {
    const session = this.session(handle);
    session.status = 'closed'; session.turn?.end('interrupted');
    await session.connection.close();
  }
  async startTurn(handle: SessionHandle, request: TurnRequest): Promise<TurnHandle> {
    const session = this.session(handle);
    if (session.status !== 'idle') throw new Error('session_not_reusable');
    const runtime=session.connection.ownedRuntime;
    if(runtime){
      const bound=runtime.starting.executionIdentity as ExecutionIdentity|undefined;
      if(!bound||!sameIdentity(bound,request.identity))throw new Error('OWNED_EXECUTION_BINDING_MISMATCH');
      if(runtime.current.phase!=='running')throw new Error('OWNED_EXECUTION_FENCED');
    }
    session.status = 'active';
    const turn = new DriverTurn(handle, request, async () => { if (session.status !== 'closed') session.status = 'tainted'; turn.end('interrupted'); await session.connection.close(); },
      (status) => { if (session.status !== 'closed') session.status = status === 'completed' ? 'idle' : 'tainted'; });
    session.turn = turn; this.turns.set(turn.handle, { session, turn });
    turn.emit({ type: 'turn_started' });
    void session.connection.run(turn).catch(async () => {
      turn.emit({ type: 'disconnected', writeReceipt: 'lost', retrySafe: false }); turn.end('failed', 'disconnected');
      if(!session.connection.ownedRuntime||['starting','running'].includes(String(session.connection.ownedRuntime.current.phase)))await session.connection.close();
    }).catch(() => {});
    return turn.handle;
  }
  async steerTask(handle: TurnHandle, identity: ExecutionIdentity, prompt: string): Promise<SteerResult> {
    void prompt;
    const reason = !sameIdentity(handle.identity, identity) ? 'stale_identity' : !this.turns.get(handle)?.turn.active ? 'turn_not_active' : 'unsupported';
    return reason === 'unsupported' ? { status: 'rejected', reason, requiresHandoff: true } : { status: 'rejected', reason, requiresHandoff: false };
  }
  async interruptTurn(handle: TurnHandle, identity: ExecutionIdentity): Promise<void> {
    if (!sameIdentity(handle.identity, identity)) throw new Error('stale_identity');
    const state = this.turns.get(handle);
    if (!state?.turn.active) throw new Error('turn_not_active');
    state.turn.end('interrupted');
    try { await state.session.connection.interrupt(state.turn); } finally { if(!state.session.connection.ownedRuntime)await state.session.connection.close(); }
  }
}
