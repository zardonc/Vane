import { randomUUID } from 'node:crypto';
import { OwnedExecutionController,sameExecutionIdentity as sameIdentity } from '@vane/agent-gateway';
import type { AgentDriver, ExecutionIdentity, NormalizedAgentEvent, SessionHandle, SteerResult, TurnHandle, TurnRequest } from '@vane/agent-gateway';
import type { RuntimeStore,TaskBinding } from '../store/runtime-store.js';
import type { RunnerRegistry } from './runner-registry.js';
import type { RotationReason, RunRecord, RunnerConfig, SessionRecord } from './types.js';
import { isExecutingRun } from './types.js';
import { contextExceeded, contextLimit, estimateTokens } from './context-guard.js';

export interface StartRunRequest extends Omit<TurnRequest, 'handoff'> {
  readonly taskId: string;
  readonly runnerId: string;
  /** Caller-produced deterministic summary saved for the next Run. */
  readonly handoffCard?: string;
  readonly completionStatus?: 'completed' | 'pending_review_changes';
  readonly resetSession?: boolean;
  readonly deadlineAt?: number;
  readonly canStart?: () => boolean;
  readonly beforeDriverStart?:()=>Promise<void>;
}
export type StartRunResult =
  | { readonly status: 'existing'; readonly run: RunRecord }
  | { readonly status: 'expired'; readonly run: RunRecord }
  | { readonly status: 'queued'; readonly run: RunRecord; readonly blockedReason: NonNullable<RunRecord['blockedReason']> }
  | { readonly status: 'started'; readonly run: RunRecord; readonly session: SessionRecord; readonly turn: TurnHandle };
interface LiveSession { readonly driver: AgentDriver; handle: SessionHandle; turn?: TurnHandle; events?: AsyncGenerator<NormalizedAgentEvent> }
function fingerprint(runner: RunnerConfig): string { return JSON.stringify([runner.driverType, runner.command, runner.defaultModel ?? null]); }

/** Owns driver handles in this process; persistent IDs never fabricate a resumable handle. */
export class SessionManager {
  private readonly live = new Map<string, LiveSession>();
  /** Only successful close in this owner process is evidence; never infer it from persisted Session status. */
  private readonly physicallyClosed=new Set<string>();
  private readonly ownedControllers=new Map<string,OwnedExecutionController>();
  private closed = false;
  constructor(private readonly store: RuntimeStore, private readonly registry: RunnerRegistry,
    private readonly driverForRunner: (runner: RunnerConfig,task:TaskBinding) => AgentDriver) {}

  /** Call only after the former runtime owner has stopped. No live CLI restoration is inferred. */
  async recoverAfterRestart(): Promise<number> {
    if (this.closed) throw new Error('session_manager_closed');
    if ([...this.live.values()].some(session => session.turn)) throw new Error('manager_has_active_turns');
    return this.store.recoverExecutions(new Set(this.live.keys()));
  }
  async interruptRun(id: string, identity: ExecutionIdentity): Promise<void> {
    const run = this.store.getRun(id);
    if (!run || !sameIdentity(run.identity, identity)) throw new Error('stale_identity');
    const live = run.sessionId ? this.live.get(run.sessionId) : undefined;
    const controller=this.ownedControllers.get(id);
    if(controller){const evidence=await controller.stop(identity,{graceMs:200,deadlineMs:5000});if(!evidence.writerStopped)throw new Error('PHYSICAL_STOP_UNCONFIRMED');return;}
    if (!live?.turn || !['running', 'waiting_human'].includes(run.status)) throw new Error('turn_not_active');
    const runtime=live.driver.ownedRuntimeFor?.(live.turn);
    if(runtime){const owned=new OwnedExecutionController(live.driver,live.turn,runtime,event=>this.store.recordDriverAudit(id,event));this.ownedControllers.set(id,owned);
      const evidence=await owned.stop(identity,{graceMs:200,deadlineMs:5000});if(!evidence.writerStopped)throw new Error('PHYSICAL_STOP_UNCONFIRMED');return;}
    await live.driver.interruptTurn(live.turn, identity);
  }
  async reconcileRun(id:string,identity:ExecutionIdentity):Promise<boolean> {
    const run=this.store.getRun(id);
    if(!run||!sameIdentity(run.identity,identity))throw new Error('stale_identity');
    const session=run.sessionId?this.store.getSession(run.sessionId):undefined;
    if(run.driverType==='replay'&&(!session||!this.live.has(session.id))){
      this.store.putRun({...run,status:isExecutingRun(run.status)?'interrupted':run.status,holdsSlot:false});
      if(session&&['active','idle'].includes(session.status)){const now=new Date().toISOString();this.store.putSession({...session,status:'closed',updatedAt:now,closedAt:now});}
      return true;
    }
    if(isExecutingRun(run.status))return false;
    if(!session)return run.status==='queued';
    if(this.physicallyClosed.has(session.id))return true;
    if(this.live.has(session.id)){await this.retire(session,'closed');return true;}
    // Replay owns no process. Lost native ownership is left for the platform gate.
    return run.driverType==='replay';
  }
  async steerRun(id: string, identity: ExecutionIdentity, prompt: string): Promise<SteerResult> {
    const run = this.store.getRun(id);
    if (!run || !sameIdentity(run.identity, identity)) return { status: 'rejected', reason: 'stale_identity', requiresHandoff: false };
    const live = run.sessionId ? this.live.get(run.sessionId) : undefined;
    if (!live?.turn || !['running', 'waiting_human'].includes(run.status)) return { status: 'rejected', reason: 'turn_not_active', requiresHandoff: false };
    const result = await live.driver.steerTask(live.turn, identity, prompt);
    if (result.status === 'accepted') {
      if (!sameIdentity(result.identity, identity)) throw new Error('driver_identity_mismatch');
      const session = this.store.getSession(run.sessionId!)!;
      this.store.putSession({ ...session, estimatedTokens: session.estimatedTokens + estimateTokens(prompt), updatedAt: new Date().toISOString() });
    }
    return result;
  }

  async startRun(input: StartRunRequest): Promise<StartRunResult> {
    const request = Object.freeze({ ...input, identity: Object.freeze({ ...input.identity }) });
    if (this.closed) throw new Error('session_manager_closed');
    const existing = this.store.getRun(request.identity.runId);
    if (existing && existing.status !== 'queued' && sameIdentity(existing.identity, request.identity)
      && existing.taskId === request.taskId && existing.runnerId === request.runnerId) return { status: 'existing', run: existing };
    const configuredRunner=this.registry.get(request.runnerId);
    const reserved = this.store.reserveRun({ id: request.identity.runId, identity: { ...request.identity }, taskId: request.taskId,
      runnerId: request.runnerId,...(configuredRunner?{driverType:configuredRunner.driverType}:{}), status: 'starting', holdsSlot: true,
      ...(request.handoffCard === undefined ? {} : { handoffCard: request.handoffCard }) });
    if (reserved.status === 'queued') return { status: 'queued', run: reserved, blockedReason: reserved.blockedReason! };
    let session: SessionRecord | undefined;
    try {
      if(request.canStart?.()===false)throw new Error('dispatch_canceled_before_start');
      await request.beforeDriverStart?.();
      if(request.canStart?.()===false)throw new Error('dispatch_canceled_before_start');
      const runner = this.registry.get(request.runnerId)!;
      const task = this.store.getTask(request.taskId)!;
      const sessionRequest = { taskId: task.id, runnerId: runner.id, cwd: task.cwd };
      const previous = this.store.listSessions(task.id).at(-1);
      let rotationReason: RotationReason | undefined;
      if (previous?.status === 'tainted') {
        rotationReason = 'session_tainted';
        await this.retire(previous, 'tainted');
      } else if (previous && request.resetSession) {
        rotationReason = 'manual_reset';
        await this.retire(previous, 'closed');
      } else if (previous && (previous.runnerId !== runner.id || previous.runnerFingerprint !== fingerprint(runner))) {
        rotationReason = 'runner_switched';
        await this.retire(previous, 'closed');
      } else if (previous && task.kind === 'kb_maintenance') {
        rotationReason = 'librarian_fresh';
        await this.retire(previous, 'closed');
      } else if (previous && contextExceeded(previous, runner.contextPolicy)) {
        rotationReason = 'context_limit';
        await this.retire(previous, 'rotated');
      } else if (previous && (previous.status !== 'idle' || !this.live.has(previous.id))) {
        rotationReason = 'session_lost';
        await this.retire(previous, previous.status === 'rotated' ? 'rotated' : 'closed');
      }
      let live: LiveSession | undefined;
      if (!rotationReason && previous?.status === 'idle' && previous.runnerId === runner.id && previous.runnerFingerprint === fingerprint(runner) && this.live.has(previous.id)) {
        live = this.live.get(previous.id)!;
        try {
          live.handle = await live.driver.resumeSession(live.handle, sessionRequest);
          session = { ...previous, driverSessionId: live.handle.sessionId, status: 'active', updatedAt: new Date().toISOString(), contextLimitTokens: contextLimit(runner.contextPolicy, previous.reportedWindowTokens) };
        } catch {
          rotationReason = 'session_lost';
          await this.retire(previous, 'closed');
          live = undefined;
        }
      }
      const handoff = rotationReason ? request.handoffCard??this.store.listRuns().filter(run => run.id !== reserved.id && run.taskId === task.id && run.handoffCard !== undefined).at(-1)?.handoffCard : undefined;
      if (!live) {
        const driver = this.driverForRunner(runner,task);
        const handle = await driver.startSession(sessionRequest);
        live = { driver, handle };
        const now = new Date().toISOString();
        session = { id: randomUUID(), driverSessionId: handle.sessionId, taskId: task.id, runnerId: runner.id, status: 'active', runnerFingerprint: fingerprint(runner),
          ...(handle.externalSessionId === undefined ? {} : { externalSessionId: handle.externalSessionId }),
          turnCount: 0, estimatedTokens: 0, contextLimitTokens: contextLimit(runner.contextPolicy),
          compactionDetected: false, createdAt: now, updatedAt: now };
        this.live.set(session.id, live);
      }
      if (!session) throw new Error('session_not_created');
      if (live.handle.taskId !== task.id || live.handle.runnerId !== runner.id) throw new Error('driver_session_binding_mismatch');
      if((request.deadlineAt!==undefined&&Date.now()>=request.deadlineAt)||request.canStart?.()===false){
        this.store.putSession(session);await this.retire(session,'closed');
        const expired={...reserved,status:'interrupted' as const,holdsSlot:false,sessionId:session.id};this.store.putRun(expired);
        return {status:'expired',run:expired};
      }
      const { reportedTokens: _previousReport, ...withoutStaleReport } = session;
      void _previousReport;
      session = { ...withoutStaleReport, turnCount: session.turnCount + 1,
        estimatedTokens: session.estimatedTokens + estimateTokens(request.prompt) + estimateTokens(handoff ?? '') };
      const run: RunRecord = { ...reserved, status: 'running', sessionId: session.id,
        ...(rotationReason ? { rotationReason } : {}), ...(handoff === undefined ? {} : { injectedHandoff: handoff }) };
      this.store.commitExecution(run, session);
      const turn = await live.driver.startTurn(live.handle, { identity: request.identity, prompt: request.prompt,
        ...(handoff === undefined ? {} : { handoff }),
        onPermission: async (permission, identity) => {
          if (!sameIdentity(identity, run.identity)) throw new Error('driver_identity_mismatch');
          this.store.setWaitingHuman(run.id);
          const decision = request.onPermission ? await request.onPermission(permission, identity) : 'deny';
          if (decision === 'allow' && !this.store.reacquireSlot(run.id)) throw new Error('runner_full');
          return decision;
        } });
      live.turn = turn;
      live.events = this.events(run, session, live, turn, request);
      const managedTurn = { ...turn, events: live.events };
      return { status: 'started', run, session, turn: managedTurn };
    } catch (error) {
      this.store.putRun({ ...this.store.getRun(reserved.id)!, status: 'failed', holdsSlot: false });
      if (session) await this.retire(session, 'tainted');
      throw error;
    }
  }
  private async *events(run: RunRecord, session: SessionRecord, live: LiveSession, turn: TurnHandle, request: StartRunRequest): AsyncGenerator<NormalizedAgentEvent> {
    let terminal = false;
    let failed = false;
    try {
      for await (const event of turn.events) {
        if (event.sessionId !== live.handle.sessionId || !sameIdentity(event.identity, run.identity)) {
          this.store.recordDriverAudit(run.id, event);
          continue;
        }
        if (event.type === 'provider_audit') { this.store.recordDriverAudit(run.id, event); continue; }
        if (event.type === 'permission_requested') this.store.setWaitingHuman(run.id);
        if (event.type === 'permission_resolved' && event.decision === 'allow' && !this.store.reacquireSlot(run.id)) throw new Error('runner_full');
        const text = event.type === 'text_delta' ? event.text : event.type === 'permission_requested' ? JSON.stringify(event.request)
          : event.type === 'write_receipt' ? JSON.stringify({ operationId: event.operationId, path: event.path }) : '';
        if (text) {
          session = { ...this.store.getSession(session.id)!, estimatedTokens: session.estimatedTokens + estimateTokens(text), updatedAt: new Date().toISOString() };
          this.store.putSession(session);
        }
        if (event.type === 'usage') {
          const reportedTokens = event.currentContextTokens ?? event.contextTokens;
          session = { ...session, ...(reportedTokens === undefined ? {} : { reportedTokens }),
            ...(event.lifetime === undefined ? {} : { lifetimeUsage: event.lifetime }),
            cacheMetrics: event.cache ?? { readTokens: event.lifetime?.cachedInputTokens ?? null, writeTokens: event.lifetime?.cacheWriteTokens ?? null,
              visibility: event.lifetime?.cachedInputTokens !== undefined || event.lifetime?.cacheWriteTokens !== undefined ? 'reported' : 'unknown' },
            ...(event.contextWindowTokens === undefined ? {} : { reportedWindowTokens: event.contextWindowTokens }),
            contextLimitTokens: contextLimit(this.registry.get(run.runnerId)!.contextPolicy, event.contextWindowTokens ?? session.reportedWindowTokens),
            updatedAt: new Date().toISOString() };
          this.store.putSession(session);
        }
        if (event.type === 'provider_compaction') {
          session = { ...this.store.getSession(session.id)!, compactionDetected: true, updatedAt: new Date().toISOString() };
          this.store.putSession(session);
        }
        if (event.type === 'turn_completed') {
          terminal = true;
          const status = event.status === 'completed' ? request.completionStatus ?? 'completed' : event.status === 'interrupted' ? 'interrupted' : 'failed';
          const persisted = this.store.getSession(session.id)!;
          session = { ...persisted, status: persisted.status === 'active' || persisted.status === 'idle'
            ? event.status === 'completed' ? 'idle' : 'tainted' : persisted.status, updatedAt: new Date().toISOString() };
          this.store.commitExecution({ ...this.store.getRun(run.id)!, status, holdsSlot: false }, session);
          if (event.status !== 'completed') await this.retire(session, 'tainted');
          else if (this.store.getTask(run.taskId)!.kind === 'kb_maintenance') await this.retire(session, 'closed');
        }
        yield event;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (live.turn === turn) { delete live.turn; delete live.events; }
      if (!terminal) {
        this.store.putRun({ ...this.store.getRun(run.id)!, status: failed ? 'failed' : 'interrupted', holdsSlot: false });
        const persisted = this.store.getSession(session.id)!;
        await this.retire(persisted, persisted.status === 'closed' || persisted.status === 'rotated' ? persisted.status : 'tainted');
      }
    }
  }
  private async retire(session: SessionRecord, status: 'closed' | 'tainted' | 'rotated'): Promise<void> {
    const now = new Date().toISOString();
    const current = this.store.getSession(session.id);
    const terminal = current?.status === 'tainted' || current?.status === 'closed' || current?.status === 'rotated' ? current.status : status;
    this.store.retireSession({ ...session, status: terminal, updatedAt: now, closedAt: now });
    const live = this.live.get(session.id);
    if (live) {
      // A protocol terminal event can arrive while the native controller is stopping.
      // Join that one stop before closing its channel; concurrent native stop commands are rejected.
      for(const run of this.store.listRuns().filter(run=>run.sessionId===session.id)){
        const controller=this.ownedControllers.get(run.id);if(controller){const evidence=await controller.stop(run.identity,{graceMs:200,deadlineMs:5000});if(!evidence.writerStopped)throw new Error('PHYSICAL_STOP_UNCONFIRMED');}
      }
      await live.driver.closeSession(live.handle); this.physicallyClosed.add(session.id);this.live.delete(session.id);
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    const errors: unknown[] = [];
    for (const id of this.live.keys()) {
      const session = this.store.getSession(id)!;
      const events = this.live.get(id)?.events;
      try {
        await this.retire(session, session.status === 'tainted' || session.status === 'rotated' ? session.status : 'closed');
        await events?.return(undefined);
      }
      catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'session_cleanup_failed');
  }
}
