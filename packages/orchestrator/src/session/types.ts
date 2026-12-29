import type { CacheMetrics, ExecutionIdentity, TokenUsage } from '@vane/agent-gateway';

export interface RunnerContextPolicy {
  readonly contextWindowTokens: number;
  readonly rotationThresholdRatio: number;
  readonly maxSessionTurns: number;
  readonly hardTokenBudget?: number;
}
export interface RunnerConfig {
  readonly id: string;
  readonly name: string;
  readonly driverType: 'replay' | 'codex_app_server' | 'acp' | 'external_mcp';
  readonly command: readonly string[];
  readonly defaultModel?: string;
  readonly maxConcurrency: number;
  readonly holdsSlotWhileWaitingHuman: boolean;
  readonly enabled: boolean;
  readonly contextPolicy: RunnerContextPolicy;
}
export type RunnerInput = Pick<RunnerConfig, 'id' | 'name' | 'driverType'> & Partial<Omit<RunnerConfig, 'id' | 'name' | 'driverType' | 'contextPolicy'>> & {
  readonly contextPolicy: Pick<RunnerContextPolicy, 'contextWindowTokens'> & Partial<Omit<RunnerContextPolicy, 'contextWindowTokens'>>;
};
export type RotationReason = 'context_limit' | 'provider_compaction' | 'session_tainted' | 'runner_switched' | 'manual_reset' | 'session_lost' | 'librarian_fresh';
export type SessionStatus = 'active' | 'idle' | 'rotated' | 'tainted' | 'closed';
export interface SessionRecord {
  readonly id: string;
  readonly driverSessionId: string;
  readonly taskId: string;
  readonly runnerId: string;
  readonly externalSessionId?: string;
  readonly status: SessionStatus;
  readonly runnerFingerprint: string;
  readonly turnCount: number;
  readonly reportedTokens?: number;
  readonly estimatedTokens: number;
  readonly contextLimitTokens: number;
  readonly reportedWindowTokens?: number;
  readonly compactionDetected: boolean;
  readonly lifetimeUsage?: TokenUsage;
  readonly cacheMetrics?: CacheMetrics;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
}
export type RunStatus = 'queued' | 'starting' | 'running' | 'waiting_human' | 'completed' | 'pending_review_changes' | 'interrupted' | 'failed';
export function isExecutingRun(status:RunStatus):boolean {
  return status==='starting'||status==='running'||status==='waiting_human';
}
export interface RunRecord {
  readonly id: string;
  readonly taskId: string;
  readonly runnerId: string;
  readonly driverType?: RunnerConfig['driverType'];
  readonly identity: ExecutionIdentity;
  readonly status: RunStatus;
  readonly holdsSlot: boolean;
  readonly sessionId?: string;
  readonly rotationReason?: RotationReason;
  readonly blockedReason?: 'runner_full' | 'runner_disabled' | 'task_busy';
  readonly handoffCard?: string;
  readonly injectedHandoff?: string;
}
