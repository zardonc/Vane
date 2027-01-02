import { randomUUID } from 'node:crypto';
import { sameExecutionIdentity, type ExecutionIdentity, type PermissionDecision, type PermissionRequest, type NormalizedAgentEvent } from '@vane/agent-gateway';
import type { RuntimeStore, TaskBinding } from '../store/runtime-store.js';
import type { SessionManager } from '../session/session-manager.js';
import type { KnowledgeSearchScope } from '@vane/knowledge-factory';
import type { WorkspaceConfirmation,WorkspaceRecord } from '../workspace/types.js';
export interface TaskExecutionGate {
  begin(task:ManagedTask,signal:AbortSignal,onOwnershipLost?:()=>void):Promise<void>;
  finalize(task:ManagedTask):Promise<void>;
  finish(task:ManagedTask,stopped:boolean):Promise<void>;
}

export type TaskState = 'draft' | 'queued' | 'active' | 'done' | 'canceled';
/** Diagnostics crossing ledger/UI boundaries contain a category and correlation only. */
function failure(code: 'TASK_EXECUTION_FAILED' | 'TASK_STOP_FAILED' | 'TASK_TURN_FAILED'): string {
  return `${code} [error:${randomUUID()}]`;
}
function turnReason(reason: string | undefined, status: string): string {
  return reason === undefined || ['failed','interrupted','wall_clock_quota','quota_exceeded'].includes(reason)
    ? reason ?? status : failure('TASK_TURN_FAILED');
}
export interface TaskKnowledgeSelection {
  readonly query?:string;readonly scope?:KnowledgeSearchScope;
  readonly pin?:readonly (readonly [string,string])[];readonly mute?:readonly (readonly [string,string])[];
}
export interface TaskTriggerMetadata {
  readonly source:'manual'|'runbook'|'cron'|'hook';readonly sourceId?:string|undefined;
}
function triggerMetadata(value:TaskTriggerMetadata|null|undefined):TaskTriggerMetadata|null {
  if(value===null||value===undefined)return null;
  if(typeof value!=='object'||Array.isArray(value)||!['manual','runbook','cron','hook'].includes(value.source)
    ||Object.keys(value).some(key=>key!=='source'&&key!=='sourceId')
    ||(value.sourceId!==undefined&&(typeof value.sourceId!=='string'||!value.sourceId.length||value.sourceId.length>128)))throw new Error('INVALID_TRIGGER_METADATA');
  return {source:value.source,...(value.sourceId===undefined?{}:{sourceId:value.sourceId})};
}
export interface TaskHandoff {
  readonly verified: readonly unknown[];
  readonly claims: readonly string[];
  readonly unresolved: readonly string[];
}
export interface ManagedTask extends TaskBinding {
  readonly deliveryContract?:'branch'|'baseline_patch';
  readonly state: TaskState;
  readonly runnerId: string;
  readonly goal: string;
  readonly knowledge?:TaskKnowledgeSelection;
  readonly acceptance: readonly string[];
  readonly frozenPaths:readonly string[];
  readonly repeatMetrics:{readonly sameBasisRepeats:number;readonly necessaryRechecks:number};
  readonly lastFailure?:{readonly scope:string;readonly reason:string};
  readonly workspace: { readonly id: string; readonly mode: 'read_only' | 'external_proposal'|'worktree'; readonly sourceCwd: string;readonly confirmation?:WorkspaceConfirmation };
  readonly requirementRevision: number;
  readonly trigger_meta_json: TaskTriggerMetadata | null;
  readonly completionPolicy: 'automatic' | 'human_review';
  readonly completionMode?:'auto_on_receipt'|'requires_human_review'|'structured_gate';
  readonly quotas: { readonly turns: number; readonly wallClockMs: number; readonly automaticContinuations: number };
  readonly turns: number;
  readonly automaticContinuations: number;
  readonly elapsedMs: number;
  readonly clock?: {readonly runId:string;readonly startedAt:number;readonly deadlineAt:number};
  /** Runbook execution accounting on an undispatched parent; never a Run/Runner claim. */
  readonly runbookClock?: {readonly executionId:string;readonly startedAt:number;readonly deadlineAt:number};
  readonly dispatch?: { readonly phase: 'pending' | 'sending' | 'sent' | 'canceled_by_restart'; readonly dueAt: number; readonly identity: ExecutionIdentity };
  readonly waitingHuman?: PermissionRequest;
  readonly inReview?: boolean;
  readonly pauseReason?: string;
  readonly stopStatus?: 'requested' | 'confirmed' | 'unknown';
  readonly resource: { readonly status: 'idle' | 'active' | 'unknown'; readonly reason?: string };
  readonly handoff: TaskHandoff;
}
export type TaskAction = 'recovery' | 'resend' | 'waiting_human' | 'in_review' | 'paused' | 'pending_dispatch';
export interface CreateTaskInput {
  readonly deliveryContract?:'branch'|'baseline_patch';
  readonly id?: string; readonly projectId: string; readonly runnerId: string; readonly goal: string;
  readonly knowledge?:TaskKnowledgeSelection;
  readonly acceptance?: readonly string[]; readonly kind?: TaskBinding['kind']; readonly cwd: string;
  readonly frozenPaths?:readonly string[];
  readonly workspaceMode?: 'read_only' | 'external_proposal'|'worktree'; readonly sourceCwd: string;
  readonly completionPolicy?: ManagedTask['completionPolicy']; readonly triggerMeta?: TaskTriggerMetadata | null;
  readonly completionMode?:ManagedTask['completionMode'];
  readonly quotas?: Partial<ManagedTask['quotas']>;
}

/** Durable dispatch intent and task policy around the existing Session/Run ledger. */
export class TaskService {
  private readonly settlement = new Map<string, Set<(task: ManagedTask) => void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly executions = new Map<string, Promise<void>>();
  private readonly executionAborts=new Map<string,AbortController>();
  private readonly permissions = new Map<string, {readonly identity:ExecutionIdentity;readonly requestId:string;readonly resolve:(decision: PermissionDecision) => void}>();
  private closed = false;
  constructor(private readonly store: RuntimeStore, private readonly sessions: SessionManager,
    private readonly ownerIncarnation: string,
    private readonly prepare: (task: ManagedTask) => Promise<{ prompt: string; evidence: unknown }>,
    private readonly changed: () => void,
    private readonly observation?: (task:ManagedTask,event:Extract<NormalizedAgentEvent,{type:'command_completed'}>,basis:unknown)=>Promise<unknown>,
    private readonly currentHandoff:(task:ManagedTask)=>TaskHandoff=task=>task.handoff,
    private readonly executionGate?:TaskExecutionGate) {
    for (const stored of this.list()) {
      const task=this.settleClock(stored);
      if(task!==stored)this.save(task);
      if (task.dispatch?.phase === 'pending') this.save({ ...task, state: 'queued', dispatch: { ...task.dispatch, phase: 'canceled_by_restart' } });
      else if (task.dispatch && ['sending', 'sent'].includes(task.dispatch.phase) && task.resource.status !== 'idle') {
        this.store.putAttentionItem({ id: `dispatch:${task.id}`, taskId: task.id,
          data: { kind: 'dispatch_reconciliation', unresolved: true, identity: task.dispatch.identity } });
        this.save({ ...task, resource: { status: 'unknown', reason: 'restart_requires_reconciliation' } });
      }
    }
  }
  list(): readonly ManagedTask[] { return this.store.listTasks().filter(task => 'state' in task) as ManagedTask[]; }
  require(id: string): ManagedTask {
    const task = this.store.getTask(id);
    if (!task || !('state' in task)) throw new Error('TASK_NOT_FOUND');
    return task as ManagedTask;
  }
  primaryAction(task: ManagedTask): TaskAction | null {
    if (this.store.listAttentionItems().some(item => item.taskId === task.id && item.data.unresolved === true)
      || this.store.listRuns().some(run => run.taskId === task.id && run.status === 'pending_review_changes')) return 'recovery';
    if (task.dispatch?.phase === 'canceled_by_restart') return 'resend';
    if (task.waitingHuman) return 'waiting_human';
    if (task.inReview) return 'in_review';
    if (task.pauseReason || task.resource.status === 'unknown') return 'paused';
    if (task.dispatch?.phase === 'pending') return 'pending_dispatch';
    return null;
  }
  view(id: string) {
    const task = this.require(id),run=task.dispatch?this.store.getRun(task.dispatch.identity.runId):undefined;
    const session=run?.sessionId?this.store.getSession(run.sessionId):undefined;
    const clock=task.clock??task.runbookClock;
    return { ...task,elapsedMs:task.elapsedMs+(clock?Math.max(0,Date.now()-clock.startedAt):0),handoff:this.currentHandoff(task), primaryAction: this.primaryAction(task),occupancy:{executionSlot:run?.holdsSlot??false,
      service:task.resource.status==='unknown'?'unknown':session&&['active','idle'].includes(session.status)
        &&this.store.getRunner(task.runnerId)?.driverType!=='replay'?'retained':'none',sessionId:session?.id??null} };
  }
  create(input: CreateTaskInput): ManagedTask {
    if (!this.store.getProject(input.projectId)) throw new Error('PROJECT_NOT_FOUND');
    if (!this.store.getRunner(input.runnerId)) throw new Error('RUNNER_NOT_FOUND');
    const id = input.id ?? randomUUID();
    if (this.store.getTask(id)) throw new Error('TASK_EXISTS');
    const task: ManagedTask = { id, projectId: input.projectId, kind: input.kind ?? 'general', cwd: input.cwd,
      state: 'draft', runnerId: input.runnerId, goal: input.goal,deliveryContract:input.deliveryContract??'branch',...(input.knowledge?{knowledge:structuredClone(input.knowledge)}:{}),
      acceptance: input.acceptance ?? [],frozenPaths:input.frozenPaths??[],repeatMetrics:{sameBasisRepeats:0,necessaryRechecks:0},
      workspace: { id: randomUUID(), mode: input.workspaceMode ?? 'read_only', sourceCwd: input.sourceCwd },
      requirementRevision: 1, trigger_meta_json: triggerMetadata(input.triggerMeta), completionPolicy: input.completionPolicy ?? 'automatic',
      completionMode:input.completionMode??(input.workspaceMode==='worktree'||input.completionPolicy==='human_review'?'requires_human_review':'auto_on_receipt'),
      quotas: { turns: 20, wallClockMs: 300_000, automaticContinuations: 2, ...input.quotas },
      turns: 0, elapsedMs: 0, automaticContinuations: 0, resource: { status: 'idle' }, handoff: { verified: [], claims: [], unresolved: [] } };
    this.save(task); return task;
  }
  dispatch(id: string, mode: 'single' | 'batch' | 'preempt' = 'single'): void {
    const task = this.require(id), action = this.primaryAction(task);
    if (this.closed || task.resource.status !== 'idle' || task.state === 'done' || task.state === 'canceled'
      || (action !== null && action !== 'resend')) throw new Error('TASK_BLOCKED');
    if(task.workspace.mode==='worktree'&&!task.workspace.confirmation)throw new Error('WORKSPACE_CONFIRMATION_REQUIRED');
    const epoch = Math.max(this.store.listRuns().filter(run => run.taskId === id).length,this.store.getWorkspace(task.workspace.id)?.ownerEpoch??0) + 1;
    const identity: ExecutionIdentity = { workspaceId: task.workspace.id, ownerIncarnation: this.ownerIncarnation,
      runId: randomUUID(), runEpoch: epoch, expectedTurnId: randomUUID(), requirementRevision: task.requirementRevision };
    if (task.turns >= task.quotas.turns || task.elapsedMs >= task.quotas.wallClockMs) {
      this.save({ ...task,state:'queued',dispatch:{phase:'pending',dueAt:Date.now(),identity},pauseReason: 'quota_exceeded' }); return;
    }
    const delay = mode === 'single' ? 0 : 5000;
    this.save({ ...task, state: 'queued', dispatch: { phase: 'pending', dueAt: Date.now() + delay, identity } });
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      const execution = this.execute(id).finally(() => { if(this.executions.get(id)===execution)this.executions.delete(id);
        for(const resolve of this.settlement.get(id)??[])resolve(this.require(id));this.settlement.delete(id); });
      this.executions.set(id, execution);
    }, delay));
  }
  bindWorkspace(id:string,record:WorkspaceRecord,confirmation:WorkspaceConfirmation):void{
    const task=this.require(id);
    if(task.resource.status!=='idle'||this.executions.has(id)||this.timers.has(id)||this.primaryAction(task)!==null||['done','canceled'].includes(task.state)
      ||record.taskId!==id||record.phase!=='ready'||record.id!==confirmation.workspaceId||record.cwd!==confirmation.cwd
      ||record.baselineSha!==confirmation.baselineSha||record.cwd!==confirmation.writeBoundary)throw new Error('WORKSPACE_TASK_BINDING');
    this.save({...task,cwd:record.cwd,workspace:{id:record.id,mode:'worktree',sourceCwd:record.sourceCwd,confirmation}});
  }
  /** Observes one dispatch through the public task boundary, without holding a Runner. */
  waitForSettlement(id: string): Promise<ManagedTask> {
    const task=this.require(id);
    if(!this.timers.has(id)&&!this.executions.has(id)&&task.dispatch?.phase!=='pending')return Promise.resolve(task);
    return new Promise(resolve=>{const listeners=this.settlement.get(id)??new Set();listeners.add(resolve);this.settlement.set(id,listeners);});
  }
  /** A frozen dependency requires a completed receipt and closed physical driver ownership. */
  async closeForArtifact(id:string):Promise<ManagedTask> {
    const task=this.require(id),identity=task.dispatch?.identity,run=identity?this.store.getRun(identity.runId):undefined;
    if(!identity||!run||run.status!=='completed'||run.holdsSlot||task.state!=='done'||task.resource.status!=='idle'||task.stopStatus
      ||this.primaryAction(task)!==null)throw new Error('TASK_ARTIFACT_NOT_READY');
    if(!await this.sessions.reconcileRun(run.id,identity))throw new Error('PHYSICAL_STOP_UNCONFIRMED');
    return this.require(id);
  }
  private save(task: ManagedTask): void { this.store.putTask(task); this.changed(); }
  private settleClock(task:ManagedTask,runId?:string):ManagedTask {
    if(!task.clock||(runId&&task.clock.runId!==runId))return task;
    const {clock,...rest}=task;
    return {...rest,elapsedMs:task.elapsedMs+Math.max(0,Date.now()-clock.startedAt)};
  }
  private currentExecution(id:string,identity:ExecutionIdentity):boolean {
    const task=this.require(id);return !!task.dispatch&&sameExecutionIdentity(task.dispatch.identity,identity)&&task.requirementRevision===identity.requirementRevision;
  }
  private async execute(id: string): Promise<void> {
    let task = this.require(id);
    if (this.closed || task.dispatch?.phase !== 'pending') return;
    const identity = task.dispatch.identity;
    const controller=new AbortController();this.executionAborts.set(id,controller);
    let deadline:ReturnType<typeof setTimeout>|undefined;
    try {
      if(task.workspace.mode==='worktree'&&!this.executionGate)throw new Error('WORKSPACE_CODE_WRITE_DISABLED');
      this.save({...task,resource:{status:'idle',reason:'waiting_runner_slot'}});
      await this.executionGate?.begin(task,controller.signal,()=>{void this.stop(id,identity,'workspace_ownership_lost').catch(()=>this.store.recordDriverAudit(identity.runId,{category:'WORKSPACE_OWNERSHIP_LOST_STOP_FAILED'}));});
      if(controller.signal.aborted||!this.currentExecution(id,identity))return;
      const prepared = await this.prepare({...task,handoff:this.currentHandoff(task)});
      task = this.require(id);
      if (task.dispatch?.phase !== 'pending' || !sameExecutionIdentity(identity, task.dispatch.identity) || this.closed) return;
      const scope=this.failureScope(task,prepared.evidence);
      if(task.lastFailure&&scope){const same=task.lastFailure.scope===scope,metrics=task.repeatMetrics??{sameBasisRepeats:0,necessaryRechecks:0};
        task={...task,repeatMetrics:{sameBasisRepeats:metrics.sameBasisRepeats+Number(same),necessaryRechecks:metrics.necessaryRechecks+Number(!same)},
          handoff:{...task.handoff,unresolved:[...task.handoff.unresolved,`${same?'Unchanged failed basis; review the previous cause':'Changed source, environment or requirements; necessary recheck'}: ${task.lastFailure.reason}`]}};
      }
      const start=Date.now(),deadlineAt=start+Math.max(0,task.quotas.wallClockMs-task.elapsedMs);
      this.save({ ...task,clock:{runId:identity.runId,startedAt:start,deadlineAt}, dispatch: { ...task.dispatch!, phase: 'sending' }, resource: { status: 'active' },
        handoff: { ...task.handoff, verified: [...task.handoff.verified, prepared.evidence] } });
      deadline=setTimeout(()=>{void this.stop(id,identity,'wall_clock_quota').catch(()=>this.store.recordDriverAudit(identity.runId,{reason:failure('TASK_STOP_FAILED')}));},Math.max(1,deadlineAt-Date.now()));
      const result = await this.sessions.startRun({ taskId: id, runnerId: task.runnerId, identity, prompt: prepared.prompt,
        resetSession:task.workspace.mode==='worktree',beforeDriverStart:()=>this.executionGate?.finalize(this.require(id))??Promise.resolve(),
        deadlineAt,canStart:()=>!this.closed&&this.currentExecution(id,identity)&&!this.require(id).stopStatus,
        handoffCard: JSON.stringify(this.currentHandoff(task)),
        onPermission: (request, reportedIdentity) => {
          if (!sameExecutionIdentity(identity, reportedIdentity)||!this.currentExecution(id,identity)) return Promise.resolve('deny');
          if(request.kind!=='question'&&!(request.kind===undefined&&this.store.getRunner(task.runnerId)?.driverType==='replay')){
            this.save({...this.require(id),pauseReason:'permission_not_authorized'});return Promise.resolve('deny');
          }
          this.save({ ...this.require(id), waitingHuman: request });
          return new Promise(resolve => { this.permissions.set(id,{identity,requestId:request.requestId,resolve}); });
        } });
      if (result.status !== 'started') {
        if(result.status==='expired'){
          const expired=this.settleClock(this.require(id),identity.runId);
          this.save({...expired,state:'active',resource:{status:'idle'},stopStatus:'confirmed',pauseReason:expired.pauseReason??'wall_clock_quota'});return;
        }
        this.save({ ...this.require(id), ...(result.status==='queued'?{dispatch:{...task.dispatch!,phase:'canceled_by_restart' as const}}:
          {pauseReason:'dispatch_requires_reconciliation'}),resource:{status:result.status==='queued'?'idle':'unknown'} }); return;
      }
      this.save({ ...this.require(id), state: 'active', turns: task.turns + 1, dispatch: { ...task.dispatch!, phase: 'sent' } });
      try {
        for await (const event of result.turn.events) {
          task = this.require(id);
          if (!sameExecutionIdentity(event.identity, identity) || !this.currentExecution(id,identity)) {
            this.store.recordDriverAudit(identity.runId, event); continue;
          }
          if (event.type === 'text_delta') this.save({ ...task, handoff: { ...task.handoff, claims: [...task.handoff.claims, event.text] } });
          if(event.type==='command_completed'&&this.observation){
            const evidence=await this.observation(task,event,prepared.evidence);
            if(!this.currentExecution(id,identity)){this.store.recordDriverAudit(identity.runId,event);continue;}
            this.save({...this.require(id),handoff:{...this.require(id).handoff,verified:[...this.require(id).handoff.verified,evidence]}});
          }
          if(event.type==='permission_resolved'&&task.waitingHuman?.requestId===event.requestId){
            const {waitingHuman:_waiting,...rest}=task;void _waiting;this.save(rest);
          }
          if (event.type === 'disconnected') {this.store.putAttentionItem({id:`dispatch:${id}`,taskId:id,data:{kind:'dispatch_reconciliation',unresolved:true,identity}});
            this.save({ ...task, resource: { status: 'unknown', reason: 'receipt_lost' },
            handoff: { ...task.handoff, unresolved: [...task.handoff.unresolved, 'Disconnected execution requires reconciliation; do not replay.'] } });
          }
          if (event.type === 'turn_completed') {
            task=task.workspace.mode==='worktree'?this.require(id):this.settleClock(this.require(id),identity.runId);
            const { waitingHuman: _waiting,lastFailure:_failure, ...withoutWaiting } = task; void _waiting;void _failure;
            const unknown = task.resource.status === 'unknown'||(task.stopStatus==='requested'&&event.status==='completed');
            const reason = turnReason(event.reason,event.status);
            if(task.stopStatus==='requested'&&event.status==='completed')this.store.recordDriverAudit(identity.runId,event);
            this.save({ ...withoutWaiting, state: event.status === 'completed' && task.completionPolicy === 'automatic' && !unknown &&task.workspace.mode!=='worktree' ? 'done' : 'active',
              ...(event.status==='failed'&&scope?{lastFailure:{scope,reason}}:{}),
              ...(task.stopStatus==='requested'?{stopStatus:unknown?'unknown' as const:'confirmed' as const}:{}),
              resource: unknown ? {status:'unknown',reason:'stop_or_receipt_requires_reconciliation'} : { status: task.workspace.mode==='worktree'?'active':'idle' },
              ...(event.status === 'completed' && task.completionPolicy === 'human_review' ? { inReview: true } : {}),
              ...(event.status !== 'completed' ? { pauseReason: task.pauseReason ?? reason } : {}),
              handoff: { ...task.handoff, verified: [...task.handoff.verified, { runId: identity.runId, identity, cwd: task.cwd,
                status: event.status, verification: 'execution_receipt_only', protection: task.workspace.mode==='worktree'?'cooperative_code_write':'read_only_driver', frozenPathsProtection: 'prompt_only' }] } });
          }
        }
      } finally { if(this.permissions.get(id)?.identity.runId===identity.runId)this.permissions.delete(id); }
    } catch(error) {
      const reason = failure('TASK_EXECUTION_FAILED');
      const category=error instanceof Error&&/^[A-Z_]{1,80}$/.test(error.message)?error.message:
        error instanceof Error&&['owned_start_failed','owned_provider_exited','rpc_timeout','connection_closed','missing_session_id','provider_exited','driver_unavailable','invalid_timeout','codex_timeout','codex_disconnected'].includes(error.message)?error.message.toUpperCase():undefined;
      this.store.recordDriverAudit(identity.runId,{reason,...(category?{category}:{})});
      if(!this.currentExecution(id,identity))return;
      task = this.require(id);
      if(task.dispatch?.phase!=='pending')this.store.putAttentionItem({id:`dispatch:${id}`,taskId:id,data:{kind:'dispatch_reconciliation',unresolved:true,identity}});
      this.save({ ...task, pauseReason: reason, resource: task.dispatch?.phase === 'pending' ? { status: 'idle',...(category?{reason:category}:{}) } : { status: 'unknown', reason: 'execution_or_cleanup_failed' },
        handoff: { ...task.handoff, unresolved: [...task.handoff.unresolved, reason] } });
    } finally {
      if(deadline)clearTimeout(deadline);
      const permission=this.permissions.get(id);if(permission&&sameExecutionIdentity(permission.identity,identity)){this.permissions.delete(id);permission.resolve('deny');}
      const current=this.require(id),settled=current.workspace.mode==='worktree'?current:this.settleClock(current,identity.runId);if(settled!==current)this.save(settled);
      this.executionAborts.delete(id);
      if(this.executionGate){
        let stopped=false;
        try{
          const run=this.store.getRun(identity.runId);
          stopped=task.workspace.mode==='worktree'?(!run||run.status==='queued'||await this.sessions.reconcileRun(identity.runId,identity)):
            this.require(id).resource.status==='idle';
          await this.executionGate.finish({...this.require(id),dispatch:{phase:'sent',dueAt:0,identity}},stopped);
          const latest=this.require(id);
          if(latest.workspace.mode==='worktree'&&stopped&&this.currentExecution(id,identity))this.save({...this.settleClock(latest,identity.runId),stopStatus:'confirmed',resource:{status:'idle',
            ...(latest.dispatch?.phase==='pending'&&latest.resource.reason?{reason:latest.resource.reason}:{})},
            state:latest.state,inReview:run?.status==='completed'?true:latest.inReview??false});
        }catch{
          const latest=this.require(id);if(this.currentExecution(id,identity)){
            this.store.putAttentionItem({id:`dispatch:${id}`,taskId:id,data:{kind:'dispatch_reconciliation',unresolved:true,identity}});
            this.save({...latest,state:'active',stopStatus:stopped?'confirmed':'unknown',resource:{status:'unknown',reason:'workspace_stop_or_drift_unconfirmed'}});
          }
        }
      }
    }
  }
  async stop(id: string, identity?: ExecutionIdentity, reason = 'stop_requested'): Promise<void> {
    const task = this.require(id);
    if (identity && (!task.dispatch || !sameExecutionIdentity(identity, task.dispatch.identity))) throw new Error('STALE_IDENTITY');
    const timer = this.timers.get(id);
    if (timer || task.dispatch?.phase === 'pending') {
      this.executionAborts.get(id)?.abort();
      if (timer) clearTimeout(timer); this.timers.delete(id);
      const { dispatch: _dispatch, ...rest } = task; void _dispatch;
      this.save({ ...rest, state: 'canceled', resource: { status: 'idle' } });
      if(!this.executions.has(id)){for(const resolve of this.settlement.get(id)??[])resolve(this.require(id));this.settlement.delete(id);}return;
    }
    if(!identity)throw new Error('EXECUTION_IDENTITY_REQUIRED');
    this.save({ ...task, pauseReason: reason,stopStatus:'requested' });
    if (task.dispatch && task.resource.status === 'active') {
      try { await this.sessions.interruptRun(task.dispatch.identity.runId, task.dispatch.identity); }
      catch { const reason=failure('TASK_STOP_FAILED');this.store.recordDriverAudit(identity.runId,{reason});
        this.save({ ...this.require(id),stopStatus:'unknown', resource: { status: 'unknown', reason } }); }
    }
  }
  answer(id: string, identity: ExecutionIdentity, requestId:string, decision: PermissionDecision): void {
    const task = this.require(id);
    if (!task.dispatch || !sameExecutionIdentity(identity, task.dispatch.identity)) throw new Error('STALE_IDENTITY');
    const pending = this.permissions.get(id); if (!pending||pending.requestId!==requestId||task.waitingHuman?.requestId!==requestId) throw new Error('NO_PENDING_PERMISSION');
    const {waitingHuman:_waiting,...rest}=task;void _waiting;
    this.permissions.delete(id);this.save(rest);pending.resolve(decision);
  }
  continue(id: string, identity: ExecutionIdentity, reason: string, automatic = false): void {
    const task=this.require(id);
    if(!task.dispatch || !sameExecutionIdentity(identity,task.dispatch.identity))throw new Error('STALE_IDENTITY');
    if(task.resource.status!=='idle' || this.primaryAction(task)==='recovery' || task.waitingHuman||task.state==='canceled'||(task.state==='done'&&automatic))throw new Error('TASK_BLOCKED');
    const {inReview:_review,pauseReason:_pause,dispatch:_dispatch,stopStatus:_stop,...rest}=task;void _review;void _pause;void _dispatch;void _stop;
    const next={...rest,state:'active' as const,automaticContinuations:task.automaticContinuations+Number(automatic),
      handoff:{...task.handoff,unresolved:[...task.handoff.unresolved,reason]}};
    if(task.turns>=task.quotas.turns || task.elapsedMs>=task.quotas.wallClockMs
      || (automatic && task.automaticContinuations>=task.quotas.automaticContinuations)){
      this.save({...next,automaticContinuations:task.automaticContinuations,dispatch:task.dispatch,pauseReason:'quota_exceeded'});return;
    }
    this.save(next);this.dispatch(id);
  }
  private control(id:string,identity:ExecutionIdentity):ManagedTask {
    const task=this.require(id);
    if(!task.dispatch||!sameExecutionIdentity(identity,task.dispatch.identity)||task.requirementRevision!==identity.requirementRevision)throw new Error('STALE_IDENTITY');
    return task;
  }
  private failureScope(task:ManagedTask,evidence:unknown):string|null {
    if(!evidence||typeof evidence!=='object'||!('basis' in evidence))return null;
    const basis=evidence.basis as {sourceDigest?:unknown;environmentDigest?:unknown};
    return typeof basis?.sourceDigest==='string'&&/^[a-f0-9]{64}$/.test(basis.sourceDigest)&&typeof basis.environmentDigest==='string'&&/^[a-f0-9]{64}$/.test(basis.environmentDigest)
      ?JSON.stringify([task.cwd,basis.sourceDigest,basis.environmentDigest,task.requirementRevision]):null;
  }
  review(id:string,identity:ExecutionIdentity,decision:'accept'|'revise',note:string,recordObservation=false):void {
    const task=this.control(id,identity);
    if(task.workspace.mode==='worktree'&&decision==='accept')throw new Error('DELIVERY_APPROVAL_REQUIRED');
    if(this.primaryAction(task)!=='in_review'||task.resource.status!=='idle')throw new Error('TASK_BLOCKED');
    const {inReview:_review,...rest}=task;void _review;
    this.store.putAttentionItem({id:`human-review:${randomUUID()}`,taskId:id,data:{kind:'human_review',identity,decision,note}});
    if(decision==='revise'){
      if(recordObservation)this.store.putAttentionItem({id:`observation:${randomUUID()}`,taskId:id,data:{kind:'observation',projectId:task.projectId,identity,note,layer:'L1',observationKind:'note',verification:'unverified',source:'human_review'}});
      const {dispatch:_dispatch,pauseReason:_pause,stopStatus:_stop,...revised}=rest;void _dispatch;void _pause;void _stop;
      this.save({...revised,state:'queued',requirementRevision:task.requirementRevision+1,handoff:{...task.handoff,unresolved:[...task.handoff.unresolved,note]}});return;
    }
    this.save({...rest,state:'done',handoff:{...task.handoff,unresolved:[...task.handoff.unresolved,note]}});
  }
  grantBudget(id:string,identity:ExecutionIdentity,reason:string,quotas:Partial<ManagedTask['quotas']>):void {
    const task=this.control(id,identity);
    if(task.resource.status!=='idle'||this.primaryAction(task)==='recovery'||['done','canceled'].includes(task.state))throw new Error('TASK_BLOCKED');
    for(const [key,value] of Object.entries(quotas))if(!Number.isSafeInteger(value)||value<task.quotas[key as keyof typeof quotas]!)throw new Error('BUDGET_MUST_NOT_DECREASE');
    this.store.putAttentionItem({id:`budget:${randomUUID()}`,taskId:id,data:{kind:'budget_grant',identity,reason,quotas}});
    const increased={...task.quotas,...quotas},available=task.turns<increased.turns&&task.elapsedMs<increased.wallClockMs;
    if(available&&task.pauseReason==='quota_exceeded')this.save({...task,quotas:increased,pauseReason:'budget_granted'});
    else this.save({...task,quotas:increased});
  }
  revise(id:string,identity:ExecutionIdentity,goal:string,acceptance:readonly string[],runnerId?:string):void {
    const task=this.control(id,identity);
    if(task.resource.status!=='idle'||this.primaryAction(task)==='recovery'||task.waitingHuman||task.state==='canceled')throw new Error('TASK_BLOCKED');
    if(runnerId&&!this.store.getRunner(runnerId))throw new Error('RUNNER_NOT_FOUND');
    const {dispatch:_dispatch,inReview:_review,pauseReason:_pause,stopStatus:_stop,...rest}=task;void _dispatch;void _review;void _pause;void _stop;
    this.store.putAttentionItem({id:`revision:${randomUUID()}`,taskId:id,data:{kind:'requirement_revision',identity,goal,acceptance}});
    this.save({...rest,state:'queued',goal,acceptance,runnerId:runnerId??task.runnerId,requirementRevision:task.requirementRevision+1});
  }
  async reconcile(id:string,identity:ExecutionIdentity):Promise<void> {
    const task=this.control(id,identity);
    const confirmed=await this.sessions.reconcileRun(identity.runId,identity);
    if(!confirmed){this.save({...task,resource:{status:'unknown',reason:'physical_stop_unconfirmed'},stopStatus:'unknown'});return;}
    await this.executionGate?.finish(task,true);
    const attention=this.store.getAttentionItem(`dispatch:${id}`);
    if(attention)this.store.putAttentionItem({...attention,data:{...attention.data,unresolved:false}});
    const {waitingHuman:_waiting,inReview:_review,...rest}=this.require(id);void _waiting;void _review;
    this.save({...rest,state:'active',resource:{status:'idle'},stopStatus:'confirmed',pauseReason:'reconciled_requires_human_continuation'});
  }
  async close(): Promise<void> {
    this.closed = true;
    for(const controller of this.executionAborts.values())controller.abort();
    for (const timer of this.timers.values()) clearTimeout(timer); this.timers.clear();
    for (const pending of this.permissions.values()) pending.resolve('deny'); this.permissions.clear();
    await this.sessions.close(); await Promise.allSettled(this.executions.values());
    for(const [id,listeners] of this.settlement)for(const resolve of listeners)resolve(this.require(id));this.settlement.clear();
  }
}
