import Database from 'better-sqlite3';
import { sameExecutionIdentity, type ExecutionIdentity } from '@vane/agent-gateway';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RunRecord, RunnerConfig, SessionRecord } from '../session/types.js';
import { isExecutingRun } from '../session/types.js';
import type { WorkspaceRecord } from '../workspace/types.js';

export interface ProjectRecord { readonly id: string; readonly name: string; readonly cwd: string }
export interface TaskBinding { readonly id: string; readonly projectId: string; readonly kind: 'general' | 'kb_maintenance'; readonly cwd: string;
  readonly requirementRevision?: number; readonly dispatch?: { readonly identity: ExecutionIdentity };
  readonly workspace?: { readonly sourceCwd: string } }
/** Supporting ledger metadata is caller-owned until the downstream engine defines its semantics. */
export interface SupportingRecord { readonly id: string; readonly taskId: string; readonly data: Readonly<Record<string, unknown>> }

/** Durable runtime ledger, not a Task state machine or a daemon. */
export class RuntimeStore {
  private readonly db: Database.Database;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      if (process.platform === 'darwin') this.db.pragma('fullfsync = ON');
      this.db.pragma('busy_timeout = 5000');
      this.db.pragma('foreign_keys = ON');
      this.db.transaction(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS projects (project_id TEXT PRIMARY KEY, data_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS runners (
          runner_id TEXT PRIMARY KEY, name TEXT NOT NULL, driver_type TEXT NOT NULL,
          command_json TEXT NOT NULL, default_model TEXT, max_concurrency INTEGER NOT NULL CHECK(max_concurrency > 0),
          context_window_tokens INTEGER NOT NULL, rotation_threshold_ratio REAL NOT NULL, max_session_turns INTEGER NOT NULL,
          hard_token_budget INTEGER, holds_slot_while_waiting_human INTEGER NOT NULL, enabled INTEGER NOT NULL,
          updated_at TEXT NOT NULL, data_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS tasks (task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id), data_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS workspaces (
          workspace_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id),
          last_op_id TEXT NOT NULL, phase TEXT NOT NULL, owner_epoch INTEGER NOT NULL CHECK(owner_epoch > 0),
          owner_incarnation TEXT NOT NULL, payload_json TEXT NOT NULL, data_json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS workspace_tasks ON workspaces(task_id);
        CREATE TABLE IF NOT EXISTS task_edges (task_id TEXT NOT NULL REFERENCES tasks(task_id), depends_on TEXT NOT NULL REFERENCES tasks(task_id), PRIMARY KEY(task_id, depends_on));
        CREATE TABLE IF NOT EXISTS schedules (schedule_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id), data_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (
          session_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id), runner_id TEXT NOT NULL REFERENCES runners(runner_id),
          external_session_id TEXT, status TEXT NOT NULL CHECK(status IN ('active','idle','rotated','tainted','closed')),
          turn_count INTEGER NOT NULL, reported_tokens INTEGER, estimated_tokens REAL NOT NULL, context_limit_tokens INTEGER NOT NULL,
          compaction_detected INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT,
          data_json TEXT NOT NULL, UNIQUE(session_id, task_id, runner_id));
        CREATE TABLE IF NOT EXISTS runs (
          run_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id), runner_id TEXT NOT NULL REFERENCES runners(runner_id),
          session_id TEXT, rotation_reason TEXT, status TEXT NOT NULL, holds_slot INTEGER NOT NULL,
          data_json TEXT NOT NULL, FOREIGN KEY(session_id, task_id, runner_id) REFERENCES sessions(session_id, task_id, runner_id));
        CREATE TABLE IF NOT EXISTS attention_items (attention_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id), data_json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS sessions_binding ON sessions(task_id, runner_id);
        CREATE INDEX IF NOT EXISTS runs_slots ON runs(runner_id, holds_slot);
        CREATE TABLE IF NOT EXISTS driver_audit (audit_id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, event_json TEXT NOT NULL);
      `)).immediate();
    } catch (error) { this.db.close(); throw error; }
  }
  close(): void { if (this.db.open) this.db.close(); }
  getWorkspace(id:string):WorkspaceRecord|undefined {return this.readJson<WorkspaceRecord>('workspaces','workspace_id',id);}
  listWorkspaces(taskId?:string):readonly WorkspaceRecord[] {
    const rows=(taskId===undefined?this.db.prepare('SELECT data_json FROM workspaces ORDER BY workspace_id').all():
      this.db.prepare('SELECT data_json FROM workspaces WHERE task_id=? ORDER BY workspace_id').all(taskId)) as {data_json:string}[];
    return rows.map(row=>JSON.parse(row.data_json) as WorkspaceRecord);
  }
  beginWorkspace(record:WorkspaceRecord):WorkspaceRecord {
    return this.db.transaction(()=>{
      const previous=this.getWorkspace(record.id);
      if(previous){if(previous.lastOpId===record.lastOpId&&previous.taskId===record.taskId)return previous;
        throw new Error('WORKSPACE_OPERATION_UNRESOLVED');}
      this.db.prepare('INSERT INTO workspaces VALUES (?,?,?,?,?,?,?,?)').run(record.id,record.taskId,record.lastOpId,record.phase,
        record.ownerEpoch,record.ownerIncarnation,JSON.stringify(record.payload),JSON.stringify(record));
      return record;
    }).immediate();
  }
  /** Full old payload participates in CAS; no filesystem, IPC or lock callbacks in this transaction. */
  casWorkspace(previous:WorkspaceRecord,next:WorkspaceRecord):boolean {
    if(next.id!==previous.id||next.taskId!==previous.taskId||next.lastOpId!==previous.lastOpId)throw new Error('WORKSPACE_CAS_BINDING');
    return this.db.prepare(`UPDATE workspaces SET phase=?,owner_epoch=?,owner_incarnation=?,payload_json=?,data_json=?
      WHERE workspace_id=? AND last_op_id=? AND phase=? AND owner_epoch=? AND owner_incarnation=? AND data_json=?`).run(
      next.phase,next.ownerEpoch,next.ownerIncarnation,JSON.stringify(next.payload),JSON.stringify(next),
      previous.id,previous.lastOpId,previous.phase,previous.ownerEpoch,previous.ownerIncarnation,JSON.stringify(previous)).changes===1;
  }
  /** Dispatch reservation/finalization are short SQLite CAS gates over both Task and Workspace identities. */
  casWorkspaceTask(previous:WorkspaceRecord,next:WorkspaceRecord,task:TaskBinding,nextTask:TaskBinding,approval?:SupportingRecord):boolean{
    return this.db.transaction(()=>{
      if(JSON.stringify(this.getTask(task.id))!==JSON.stringify(task))return false;
      if(approval&&this.getAttentionItem(approval.id))throw new Error('DELIVERY_APPROVAL_ID_REUSED');
      if(!this.casWorkspace(previous,next))return false;
      this.putTask(nextTask);if(approval)this.putAttentionItem(approval);return true;
    }).immediate();
  }
  casWorkspaceExecution(previous:WorkspaceRecord,next:WorkspaceRecord,identity:ExecutionIdentity,phase:'pending'|'sending'):boolean{
    return this.db.transaction(()=>{
      const task=this.getTask(previous.taskId) as (TaskBinding&{dispatch?:{phase:string;identity:ExecutionIdentity};workspace?:{id:string;confirmation?:{cwd:string;baselineSha:string;writeBoundary:string}}})|undefined;
      if(!task?.dispatch||task.dispatch.phase!==phase||!sameExecutionIdentity(task.dispatch.identity,identity)||task.requirementRevision!==identity.requirementRevision
        ||task.cwd!==previous.cwd||task.workspace?.id!==previous.id||task.workspace.confirmation?.cwd!==previous.cwd
        ||task.workspace.confirmation.baselineSha!==previous.baselineSha||task.workspace.confirmation.writeBoundary!==previous.cwd)return false;
      if(phase==='sending'){const run=this.getRun(identity.runId);if(!run||run.status!=='starting'||run.taskId!==task.id||!sameExecutionIdentity(run.identity,identity))return false;}
      else if(identity.runEpoch<=previous.ownerEpoch)return false;
      return this.casWorkspace(previous,next);
    }).immediate();
  }
  bindWorkspaceRun(workspaceId:string,runId:string):void {
    const workspace=this.getWorkspace(workspaceId),run=this.getRun(runId);
    if(!workspace||workspace.phase!=='ready'||!run||run.taskId!==workspace.taskId||run.identity.workspaceId!==workspaceId
      ||(workspace.runId!==undefined&&workspace.runId!==runId))throw new Error('WORKSPACE_RUN_BINDING');
    if(!this.casWorkspace(workspace,{...workspace,runId}))throw new Error('WORKSPACE_STALE_OWNER');
  }
  recordDriverAudit(runId: string, event: unknown): void {
    this.db.prepare('INSERT INTO driver_audit(run_id, event_json) VALUES (?, ?)').run(runId, JSON.stringify(event));
  }
  listDriverAudit(runId: string): readonly unknown[] {
    return (this.db.prepare('SELECT event_json FROM driver_audit WHERE run_id = ? ORDER BY audit_id').all(runId) as { event_json: string }[])
      .map(row => JSON.parse(row.event_json) as unknown);
  }
  diagnostics() {
    return {
      tables: (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(row => row.name),
      journalMode: this.db.pragma('journal_mode', { simple: true }) as string,
      synchronous: this.db.pragma('synchronous', { simple: true }) as number,
      busyTimeout: this.db.pragma('busy_timeout', { simple: true }) as number,
      foreignKeys: this.db.pragma('foreign_keys', { simple: true }) as number,
      fullfsync: this.db.pragma('fullfsync', { simple: true }) as number,
    };
  }
  putProject(project: ProjectRecord): void {
    this.db.prepare('INSERT INTO projects VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET data_json = excluded.data_json').run(project.id, JSON.stringify(project));
  }
  getProject(id: string): ProjectRecord | undefined { return this.readJson<ProjectRecord>('projects', 'project_id', id); }
  listProjects(): readonly ProjectRecord[] { return this.listJson<ProjectRecord>('projects'); }
  putTask(task: TaskBinding): void {
    this.db.prepare('INSERT INTO tasks VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET project_id = excluded.project_id, data_json = excluded.data_json').run(task.id, task.projectId, JSON.stringify(task));
  }
  getTask(id: string): TaskBinding | undefined { return this.readJson<TaskBinding>('tasks', 'task_id', id); }
  listTasks(): readonly TaskBinding[] { return this.listJson<TaskBinding>('tasks'); }
  addTaskEdge(taskId: string, dependsOn: string): void { this.db.prepare('INSERT OR IGNORE INTO task_edges VALUES (?, ?)').run(taskId, dependsOn); }
  listTaskEdges(): readonly { readonly taskId: string; readonly dependsOn: string }[] {
    return this.db.prepare('SELECT task_id AS taskId, depends_on AS dependsOn FROM task_edges ORDER BY task_id, depends_on').all() as { taskId: string; dependsOn: string }[];
  }
  putSchedule(record: SupportingRecord): void { this.putSupporting('schedules', 'schedule_id', record); }
  getSchedule(id: string): SupportingRecord | undefined { return this.readJson<SupportingRecord>('schedules', 'schedule_id', id); }
  putAttentionItem(record: SupportingRecord): void { this.putSupporting('attention_items', 'attention_id', record); }
  putAttentionItems(records:readonly SupportingRecord[]):void {
    this.db.transaction(()=>{for(const record of records)this.putSupporting('attention_items','attention_id',record);}).immediate();
  }
  /** Reserve one knowledge approval owner and publish its durable intent in a short transaction. */
  putKnowledgeApprovalItems(approvalRequestId:string,ownerId:string,records:readonly SupportingRecord[]):void {
    this.db.transaction(()=>{
      for(const record of this.listAttentionItems()){
        if(record.id===ownerId)continue;
        const approval=record.data.kind==='knowledge_write'?record.data.approval as {approvalRequestId?:string}
          :record.data.kind==='knowledge_replacement'?record.data.batch as {approvalRequestId?:string}:undefined;
        if(approval?.approvalRequestId===approvalRequestId)throw new Error('APPROVAL_ID_REUSED');
      }
      for(const record of records)this.putSupporting('attention_items','attention_id',record);
    }).immediate();
  }
  getAttentionItem(id: string): SupportingRecord | undefined { return this.readJson<SupportingRecord>('attention_items', 'attention_id', id); }
  listAttentionItems(): readonly SupportingRecord[] { return this.listJson<SupportingRecord>('attention_items'); }
  private putSupporting(table: string, key: string, record: SupportingRecord): void {
    this.db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?) ON CONFLICT(${key}) DO UPDATE SET task_id=excluded.task_id, data_json=excluded.data_json`)
      .run(record.id, record.taskId, JSON.stringify(record));
  }
  /** Registry persistence. Referenced configurations cannot be deleted. */
  putRunner(runner: RunnerConfig, insertOnly = false): void {
    const sql = `INSERT INTO runners VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${insertOnly ? '' : `ON CONFLICT(runner_id) DO UPDATE SET
      name=excluded.name, driver_type=excluded.driver_type, command_json=excluded.command_json, default_model=excluded.default_model,
      max_concurrency=excluded.max_concurrency, context_window_tokens=excluded.context_window_tokens, rotation_threshold_ratio=excluded.rotation_threshold_ratio,
      max_session_turns=excluded.max_session_turns, hard_token_budget=excluded.hard_token_budget,
      holds_slot_while_waiting_human=excluded.holds_slot_while_waiting_human, enabled=excluded.enabled, updated_at=excluded.updated_at, data_json=excluded.data_json`}`;
    this.db.transaction(() => {
      this.db.prepare(sql).run(runner.id, runner.name, runner.driverType, JSON.stringify(runner.command), runner.defaultModel ?? null,
        runner.maxConcurrency, runner.contextPolicy.contextWindowTokens, runner.contextPolicy.rotationThresholdRatio,
        runner.contextPolicy.maxSessionTurns, runner.contextPolicy.hardTokenBudget ?? null, Number(runner.holdsSlotWhileWaitingHuman), Number(runner.enabled),
        new Date().toISOString(), JSON.stringify(runner));
      // Changing the policy changes accounting for already suspended Runs too.
      for (const run of this.listRuns().filter(run => run.runnerId === runner.id && run.status === 'waiting_human')) {
        this.putRun({ ...run, holdsSlot: runner.holdsSlotWhileWaitingHuman });
      }
    }).immediate();
  }
  getRunner(id: string): RunnerConfig | undefined { return this.readJson<RunnerConfig>('runners', 'runner_id', id); }
  listRunners(): readonly RunnerConfig[] { return this.listJson<RunnerConfig>('runners'); }
  removeRunner(id: string): void { this.db.prepare('DELETE FROM runners WHERE runner_id = ?').run(id); }
  countSlots(id: string): number { return (this.db.prepare('SELECT COUNT(*) AS count FROM runs WHERE runner_id = ? AND holds_slot = 1').get(id) as { count: number }).count; }
  putRun(run: RunRecord): void {
    this.db.transaction(() => {
      const current = this.getRun(run.id);
      if (current && (current.taskId !== run.taskId || current.runnerId !== run.runnerId
        || (current.sessionId !== undefined && current.sessionId !== run.sessionId)
        || !sameExecutionIdentity(current.identity, run.identity))) throw new Error('run_binding_immutable');
      this.db.prepare(`INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET
        session_id=excluded.session_id, rotation_reason=excluded.rotation_reason, status=excluded.status, holds_slot=excluded.holds_slot, data_json=excluded.data_json`)
        .run(run.id, run.taskId, run.runnerId, run.sessionId ?? null, run.rotationReason ?? null, run.status, Number(run.holdsSlot), JSON.stringify(run));
    }).immediate();
  }
  getRun(id: string): RunRecord | undefined { return this.readJson<RunRecord>('runs', 'run_id', id); }
  listRuns(): readonly RunRecord[] { return this.listJson<RunRecord>('runs'); }
  putSession(session: SessionRecord): void {
    this.db.transaction(() => {
      const current = this.getSession(session.id);
      if (current && (current.taskId !== session.taskId || current.runnerId !== session.runnerId)) throw new Error('session_binding_immutable');
      if (current && ['closed', 'tainted', 'rotated'].includes(current.status) && current.status !== session.status) throw new Error('session_archived');
      this.db.prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET
        external_session_id=excluded.external_session_id, status=excluded.status, turn_count=excluded.turn_count,
        reported_tokens=excluded.reported_tokens, estimated_tokens=excluded.estimated_tokens, context_limit_tokens=excluded.context_limit_tokens,
        compaction_detected=excluded.compaction_detected, updated_at=excluded.updated_at, closed_at=excluded.closed_at, data_json=excluded.data_json`)
        .run(session.id, session.taskId, session.runnerId, session.externalSessionId ?? null, session.status, session.turnCount,
          session.reportedTokens ?? null, session.estimatedTokens, session.contextLimitTokens, Number(session.compactionDetected),
          session.createdAt, session.updatedAt, session.closedAt ?? null, JSON.stringify(session));
    }).immediate();
  }
  getSession(id: string): SessionRecord | undefined { return this.readJson<SessionRecord>('sessions', 'session_id', id); }
  listSessions(taskId?: string): readonly SessionRecord[] {
    return this.listJson<SessionRecord>('sessions').filter(session => taskId === undefined || session.taskId === taskId);
  }
  /** No asynchronous work is performed while SQLite holds a reservation transaction. */
  reserveRun(input: RunRecord): RunRecord {
    return this.db.transaction(() => {
      const previous = this.getRun(input.id);
      if (previous && (previous.status !== 'queued' || !sameExecutionIdentity(previous.identity, input.identity)
        || previous.taskId !== input.taskId || previous.runnerId !== input.runnerId)) throw new Error('run_already_exists');
      const runner = this.getRunner(input.runnerId);
      if (!runner) throw new Error('unknown_runner');
      if (!this.getTask(input.taskId)) throw new Error('unknown_task');
      const busy = this.listRuns().some(run => run.id !== input.id && run.taskId === input.taskId
        && isExecutingRun(run.status));
      const blockedReason = !runner.enabled ? 'runner_disabled' : busy ? 'task_busy'
        : this.countSlots(runner.id) >= runner.maxConcurrency ? 'runner_full' : undefined;
      const run: RunRecord = blockedReason ? { ...input, status: 'queued', holdsSlot: false, blockedReason }
        : { ...input, status: 'starting', holdsSlot: true };
      this.putRun(run);
      return run;
    }).immediate();
  }
  /** Commit the Run and its Session lifecycle together. */
  commitExecution(run: RunRecord, session: SessionRecord): void {
    this.db.transaction(() => { this.putSession(session); this.putRun(run); }).immediate();
  }
  retireSession(session: SessionRecord): void {
    this.db.transaction(() => {
      this.putSession(session);
      for (const run of this.listRuns()) {
        if (run.sessionId === session.id && isExecutingRun(run.status)) {
          this.putRun({ ...run, status: 'interrupted', holdsSlot: false });
        }
      }
    }).immediate();
  }
  setWaitingHuman(id: string): void {
    this.db.transaction(() => {
      const run = this.getRun(id)!;
      if (!['running', 'waiting_human'].includes(run.status)) return;
      const runner = this.getRunner(run.runnerId)!;
      this.putRun({ ...run, status: 'waiting_human', holdsSlot: runner.holdsSlotWhileWaitingHuman });
    }).immediate();
  }
  /** Admission must happen before the Driver receives an allow decision. */
  reacquireSlot(id: string): boolean {
    return this.db.transaction(() => {
      const run = this.getRun(id)!;
      if (!['running', 'waiting_human'].includes(run.status)) return false;
      const runner = this.getRunner(run.runnerId)!;
      if (!run.holdsSlot && this.countSlots(runner.id) >= runner.maxConcurrency) {
        this.putRun({ ...run, blockedReason: 'runner_full' });
        return false;
      }
      const { blockedReason: _blocked, ...unblocked } = run;
      void _blocked;
      this.putRun({ ...unblocked, status: 'running', holdsSlot: true });
      return true;
    }).immediate();
  }
  /** Caller guarantees the previous process owner has stopped; this only recovers the execution ledger. */
  recoverExecutions(liveSessionIds: ReadonlySet<string>): number {
    return this.db.transaction(() => {
      let recovered = 0;
      for (const run of this.listRuns()) {
        if (isExecutingRun(run.status) && (!run.sessionId || !liveSessionIds.has(run.sessionId))) {
          this.putRun({ ...run, status: 'failed', holdsSlot: false });
          recovered++;
        }
      }
      const now = new Date().toISOString();
      for (const session of this.listSessions()) {
        if (!liveSessionIds.has(session.id) && ['active', 'idle'].includes(session.status)) {
          this.putSession({ ...session, status: 'closed', updatedAt: now, closedAt: now });
        }
      }
      return recovered;
    }).immediate();
  }
  private listJson<T>(table: string): T[] {
    return (this.db.prepare(`SELECT data_json FROM ${table} ORDER BY rowid`).all() as { data_json: string }[]).map(row => JSON.parse(row.data_json) as T);
  }
  private readJson<T>(table: string, key: string, id: string): T | undefined {
    const row = this.db.prepare(`SELECT data_json FROM ${table} WHERE ${key} = ?`).get(id) as { data_json: string } | undefined;
    return row ? JSON.parse(row.data_json) as T : undefined;
  }
}
