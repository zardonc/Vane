/** Browser-safe daemon wire types. This module has no runtime imports. */
import type { KnowledgeSearchHit, ProjectFactHit } from '@vane/knowledge-factory';
import type { ManagedTask, TaskAction } from '@vane/orchestrator';
export type { KnowledgeProposal } from '@vane/orchestrator';
export type { ExecutionIdentity } from '@vane/agent-gateway';
export type { WorkspaceRecord } from '@vane/orchestrator';
export type TaskView=ManagedTask & {readonly primaryAction:TaskAction|null;readonly occupancy?:{readonly executionSlot:boolean;readonly service:string;readonly sessionId:string|null}};

export interface PreviewEntry {
  readonly id:string;readonly tier:1|2;readonly kind:'knowledge'|'fact';readonly selected:boolean;
  readonly reasons:readonly string[];readonly bytes:number;readonly tokens:null;readonly content:string;
  readonly key?:readonly [string,string];readonly level?:'declared'|'observed'|'verified';
  readonly anchors?:KnowledgeSearchHit['freshness']['anchors'];readonly layer?:string;
}
export interface ContextPreview {
  readonly entries:readonly PreviewEntry[];
  readonly tiers:readonly {readonly tier:number;readonly text:string;readonly bytes:number;readonly tokens:null;readonly sha256:string;readonly budgetBytes:number|null}[];
  readonly stableSha256:string;readonly vaneSha256:string;
  readonly actual:{readonly cwd:string;readonly baseline:string|null;readonly workspaceId:string|null};
  readonly anchorIndex:readonly {readonly path:string;readonly key:readonly [string,string];readonly lines:readonly [number,number];readonly state:KnowledgeSearchHit['freshness']['anchors'][number]['state']}[];
  readonly facts:readonly ProjectFactHit[];
  readonly visibility:{readonly driverInput:'unknown';readonly providerInput:'unknown';readonly cacheInputTokens:null;readonly cacheReadTokens:null;readonly prefixControlled:false};
  readonly warnings:readonly string[];
  readonly runEvidenceContract:{readonly source:'L0 runs';readonly required:readonly string[];readonly executionGrading:'declared_observed_verified'};
}
