import type { ExecutionIdentity, RuntimeEvidence } from '@vane/agent-gateway';
import type { DeliveryRecord } from './delivery-types.js';

export type WorkspacePhase='intent'|'occupied'|'registered'|'materialized'|'setup_running'|'prepared'|'ready'|'preserved'|'cleanup_pending'|'removed';
export interface SetupPlan {
  readonly command:string; readonly args:readonly string[];
  /** Approval and R10 receipt are resolved by trusted host configuration, never by the request. */
  readonly approvalId:string; readonly evidenceId:string; readonly implementationVersion:string;
  readonly identity:ExecutionIdentity;
  readonly idempotencyKey?:string|undefined;
}
export interface WorkspacePayload {
  readonly selectedCommit:string;
  readonly setup?:SetupPlan;
  readonly configuration?:readonly string[];
  readonly setupEvidence?:RuntimeEvidence;
  readonly delivery?:DeliveryRecord;
  readonly execution?:{readonly phase:'reserved'|'finalized'|'idle'|'unknown';readonly identity:ExecutionIdentity;readonly protectedDigest:string};
}
export interface WorkspaceConfirmation {readonly workspaceId:string;readonly cwd:string;readonly baselineSha:string;readonly writeBoundary:string}
export interface WorkspaceRecord {
  readonly id:string; readonly taskId:string; readonly mode:'worktree'|'read_only'; readonly ownership:'managed'|'external';
  readonly sourceCwd:string; readonly cwd:string; readonly controlRoot:string; readonly rootIdentity:string;
  readonly repoKey:string; readonly commonDir:string; readonly baseHeadSha:string; readonly baselineSha:string; readonly expectedHeadSha:string;
  readonly lastOpId:string; readonly phase:WorkspacePhase; readonly ownerEpoch:number; readonly ownerIncarnation:string;
  readonly reservationPath:string; readonly directoryIdentity?:string; readonly runId?:string;
  readonly setupStatus:'not_required'|'pending'|'running'|'unknown'|'succeeded'|'failed';
  readonly payload:WorkspacePayload; readonly error?:string;
}
export interface WorkspacePrepare {
  readonly taskId:string; readonly workspaceId:string; readonly operationId:string; readonly sourceCwd:string; readonly selectedCommit:string;
  readonly controlRoot:string; readonly setup?:SetupPlan|undefined; readonly configuration?:readonly string[]|undefined;
}
export interface WorkspacePort {
  prepare(request:WorkspacePrepare,signal?:AbortSignal):Promise<WorkspaceRecord>;
  reconcile(id:string,signal?:AbortSignal):Promise<WorkspaceRecord>;
  get(id:string):WorkspaceRecord|undefined;
  list(taskId?:string):readonly WorkspaceRecord[];
  close():Promise<void>;
}
