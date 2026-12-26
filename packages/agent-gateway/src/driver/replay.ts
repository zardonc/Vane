import type { AgentDriver, AgentEventPayload, ExecutionIdentity, NormalizedAgentEvent, SessionHandle, SessionRequest, SteerResult, TokenUsage, TurnHandle, TurnRequest } from './contracts.js';

export type ReplayStep = Extract<AgentEventPayload, { type: 'text_delta' | 'permission_requested' | 'write_receipt' | 'usage' | 'provider_compaction' }>
  | { readonly type: 'disconnected'; readonly writeReceipt: 'lost' | 'none' };
export type ReplayScript = readonly ReplayStep[] | ((request: TurnRequest, session: SessionHandle) => readonly ReplayStep[]);

function snapshot(script: readonly ReplayStep[]): readonly ReplayStep[] {
  return Object.freeze(script.map((step) => {
    if (step.type === 'usage') return Object.freeze({ ...step, ...(step.lifetime ? { lifetime: Object.freeze({ ...step.lifetime }) } : {}),
      ...(step.lastCall ? { lastCall: Object.freeze({ ...step.lastCall }) } : {}) });
    if (step.type === 'permission_requested') return Object.freeze({ ...step, request: Object.freeze({ ...step.request }) });
    return Object.freeze({ ...step });
  }));
}
interface ReplaySession {
  readonly handle: SessionHandle;
  status: 'idle' | 'active' | 'tainted' | 'closed';
  turn?: ReplayTurn;
  usage?: TokenUsage;
}
interface ReplayTurn {
  active: boolean;
  interrupted: boolean;
  readonly cancel: () => void;
}
interface ReplayExecution {
  readonly session: ReplaySession;
  readonly state: ReplayTurn;
  readonly request: TurnRequest;
  readonly canceled: Promise<undefined>;
  readonly emit: (payload: AgentEventPayload) => NormalizedAgentEvent;
}
function sameIdentity(a: ExecutionIdentity, b: ExecutionIdentity): boolean {
  return a.runId === b.runId && a.runEpoch === b.runEpoch
    && a.expectedTurnId === b.expectedTurnId && a.requirementRevision === b.requirementRevision;
}
function recordUsage(session: ReplaySession, usage: TokenUsage): void {
  for (const key of Object.keys(usage) as (keyof TokenUsage)[]) {
    const count = usage[key]!;
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('invalid_usage');
    if (count < (session.usage?.[key] ?? 0)) throw new Error('non_monotonic_usage');
  }
  session.usage = Object.freeze({ ...session.usage, ...usage });
}
async function* replayStep(step: ReplayStep, execution: ReplayExecution): AsyncGenerator<NormalizedAgentEvent, boolean> {
  const { session, state, request, canceled, emit } = execution;
  if (step.type === 'usage' && step.lifetime) recordUsage(session, step.lifetime);
  if (step.type === 'disconnected') {
    state.active = false;
    session.status = 'tainted';
    yield emit({ ...step, retrySafe: false });
    yield emit({ type: 'turn_completed', status: 'failed', reason: 'disconnected' });
    return true;
  }
  yield emit(step);
  if (step.type !== 'permission_requested' || state.interrupted) return false;
  const decision = await Promise.race([
    request.onPermission ? request.onPermission(step.request, request.identity) : Promise.resolve('deny' as const), canceled,
  ]);
  if (state.interrupted) return false;
  yield emit({ type: 'permission_resolved', requestId: step.request.requestId, decision: decision ?? 'deny' });
  if (decision === 'allow') return false;
  state.active = false;
  session.status = 'tainted';
  yield emit({ type: 'turn_completed', status: 'failed', reason: 'permission_denied' });
  return true;
}
async function* replayEvents(execution: ReplayExecution, script: readonly ReplayStep[]): AsyncGenerator<NormalizedAgentEvent> {
  const { session, state, emit } = execution;
  let completed = false;
  try {
    yield emit({ type: 'turn_started' });
    for (const step of script) {
      if (state.interrupted) break;
      if (yield* replayStep(step, execution)) { completed = true; return; }
    }
    completed = true;
    state.active = false;
    if (session.status !== 'closed') session.status = state.interrupted ? 'tainted' : 'idle';
    yield emit({ type: 'turn_completed', status: state.interrupted ? 'interrupted' : 'completed' });
  } finally {
    state.active = false;
    if (!completed && session.status !== 'closed') session.status = 'tainted';
  }
}
/** In-memory only: no process, filesystem, network or model operations. */
export class ReplayDriver implements AgentDriver {
  private static nextDriver = 0;
  private readonly driverId = ++ReplayDriver.nextDriver;
  private nextSession = 0;
  private readonly sessions = new Map<string, ReplaySession>();
  private readonly turns = new WeakMap<TurnHandle, ReplayTurn>();
  private readonly script: ReplayScript;
  constructor(script: ReplayScript) { this.script = typeof script === 'function' ? script : snapshot(script); }

  async startSession(request: SessionRequest): Promise<SessionHandle> {
    const handle = Object.freeze({ sessionId: `replay-${this.driverId}-session-${++this.nextSession}`, taskId: request.taskId, runnerId: request.runnerId });
    this.sessions.set(handle.sessionId, { handle, status: 'idle' });
    return handle;
  }
  private session(handle: SessionHandle): ReplaySession {
    const session = this.sessions.get(handle.sessionId);
    if (!session || session.handle !== handle) throw new Error('unknown_session');
    return session;
  }
  async resumeSession(handle: SessionHandle, request: SessionRequest): Promise<SessionHandle> {
    const session = this.session(handle);
    if (session.status !== 'idle') throw new Error('session_not_reusable');
    if (handle.taskId !== request.taskId || handle.runnerId !== request.runnerId) throw new Error('session_binding_mismatch');
    return handle;
  }
  async closeSession(handle: SessionHandle): Promise<void> {
    const session = this.session(handle);
    session.turn?.cancel();
    session.status = 'closed';
  }
  async startTurn(handle: SessionHandle, input: TurnRequest): Promise<TurnHandle> {
    const session = this.session(handle);
    if (session.status !== 'idle') throw new Error('session_not_reusable');
    const identity = Object.freeze({ ...input.identity });
    const request = Object.freeze({ ...input, identity });
    const script = typeof this.script === 'function' ? snapshot(this.script(request, handle)) : this.script;
    let wake!: () => void;
    const canceled = new Promise<undefined>((resolve) => { wake = () => resolve(undefined); });
    const state: ReplayTurn = { active: true, interrupted: false, cancel: () => { state.interrupted = true; wake(); } };
    session.status = 'active';
    session.turn = state;
    let sequence = 0;
    const emit = (payload: AgentEventPayload): NormalizedAgentEvent => Object.freeze({ ...payload, identity, sessionId: handle.sessionId, sequence: ++sequence });
    const events = replayEvents({ session, state, request, canceled, emit }, script);
    const turn = Object.freeze({ identity, sessionId: handle.sessionId, events });
    this.turns.set(turn, state);
    return turn;
  }
  async steerTask(turn: TurnHandle, identity: ExecutionIdentity, prompt: string): Promise<SteerResult> {
    void prompt;
    const reason = !sameIdentity(turn.identity, identity) ? 'stale_identity'
      : !this.turns.get(turn)?.active ? 'turn_not_active' : 'unsupported';
    return reason === 'unsupported' ? { status: 'rejected', reason, requiresHandoff: true }
      : { status: 'rejected', reason, requiresHandoff: false };
  }
  async interruptTurn(turn: TurnHandle, identity: ExecutionIdentity): Promise<void> {
    if (!sameIdentity(turn.identity, identity)) throw new Error('stale_identity');
    const state = this.turns.get(turn);
    if (!state?.active) throw new Error('turn_not_active');
    state.cancel();
  }
}
