/** All control commands and events refer to this exact execution revision. */
export interface ExecutionIdentity {
  readonly workspaceId: string;
  readonly ownerIncarnation: string;
  readonly runId: string;
  readonly runEpoch: number;
  readonly expectedTurnId: string;
  readonly requirementRevision: number;
}

export function isExecutionIdentity(value:unknown):value is ExecutionIdentity {
  if(!value||typeof value!=='object')return false;
  const identity=value as Partial<ExecutionIdentity>;
  return (['workspaceId','ownerIncarnation','runId','expectedTurnId'] as const).every(key=>typeof identity[key]==='string'&&identity[key].length>0)
    &&typeof identity.runEpoch==='number'&&Number.isSafeInteger(identity.runEpoch)&&identity.runEpoch>0
    &&typeof identity.requirementRevision==='number'&&Number.isSafeInteger(identity.requirementRevision)&&identity.requirementRevision>0;
}

export function sameExecutionIdentity(a: ExecutionIdentity, b: ExecutionIdentity): boolean {
  return isExecutionIdentity(a)&&isExecutionIdentity(b)&&a.workspaceId === b.workspaceId && a.ownerIncarnation === b.ownerIncarnation
    && a.runId === b.runId && a.runEpoch === b.runEpoch
    && a.expectedTurnId === b.expectedTurnId && a.requirementRevision === b.requirementRevision;
}

export interface SessionHandle {
  readonly sessionId: string;
  readonly taskId: string;
  readonly runnerId: string;
  readonly externalSessionId?: string;
}

export interface SessionRequest {
  readonly taskId: string;
  readonly runnerId: string;
  readonly cwd: string;
}

export interface PermissionRequest {
  readonly requestId: string;
  readonly description: string;
  readonly kind?: 'question' | 'command' | 'file_change' | 'unknown';
}
export type PermissionDecision = 'allow' | 'deny';

/** Lifetime usage is accounting, never exact context occupancy. */
export interface TokenUsage {
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly reasoningOutputTokens?: number;
  readonly cacheWriteTokens?: number;
}

export interface CacheMetrics {
  readonly readTokens: number | null;
  readonly writeTokens: number | null;
  readonly visibility: 'reported' | 'unknown';
}

export type AgentEventPayload =
  | { readonly type: 'turn_started' }
  | { readonly type: 'provider_audit'; readonly reason: 'stale_event' | 'unknown_event'; readonly method: string }
  | { readonly type: 'text_delta'; readonly text: string }
  | { readonly type: 'permission_requested'; readonly request: PermissionRequest }
  | { readonly type: 'permission_resolved'; readonly requestId: string; readonly decision: PermissionDecision }
  | { readonly type: 'usage'; readonly lifetime?: TokenUsage; readonly lastCall?: TokenUsage; readonly cache?: CacheMetrics; readonly currentContextTokens?: number; /** Legacy reliable occupancy field, never cumulative usage. */ readonly contextTokens?: number; readonly contextWindowTokens?: number }
  | { readonly type: 'provider_compaction'; readonly reason: 'compaction' | 'truncation' }
  | { readonly type: 'write_receipt'; readonly operationId: string; readonly path: string }
  | { readonly type: 'command_completed'; readonly commandId:string; readonly command:string; readonly cwd:string; readonly exitCode:number|null; readonly output:string }
  | { readonly type: 'disconnected'; readonly writeReceipt: 'lost' | 'none'; readonly retrySafe: false }
  | { readonly type: 'turn_completed'; readonly status: 'completed' | 'interrupted' | 'failed'; readonly reason?: string };

export type NormalizedAgentEvent = AgentEventPayload & {
  readonly identity: ExecutionIdentity;
  readonly sessionId: string;
  readonly sequence: number;
};

export interface TurnRequest {
  readonly identity: ExecutionIdentity;
  readonly prompt: string;
  /** Deterministic caller-produced handoff; the driver never generates a model summary. */
  readonly handoff?: string;
  readonly onPermission?: (request: PermissionRequest, identity: ExecutionIdentity) => Promise<PermissionDecision>;
}

export interface TurnHandle {
  readonly identity: ExecutionIdentity;
  readonly sessionId: string;
  /** Single-consumer stream. A disconnected stream must never be automatically retried. */
  readonly events: AsyncIterable<NormalizedAgentEvent>;
}

export type SteerResult =
  | { readonly status: 'accepted'; readonly identity: ExecutionIdentity }
  | { readonly status: 'rejected'; readonly reason: 'unsupported'; readonly requiresHandoff: true }
  | { readonly status: 'rejected'; readonly reason: 'stale_identity' | 'turn_not_active'; readonly requiresHandoff: false };

export interface AgentDriver {
  /** Actual native-owned provider binding when the adapter has one. */
  ownedRuntimeFor?(turn:TurnHandle):import('../runtime/platform.js').OwnedRuntime|undefined;
  startSession(request: SessionRequest): Promise<SessionHandle>;
  resumeSession(session: SessionHandle, request: SessionRequest): Promise<SessionHandle>;
  closeSession(session: SessionHandle): Promise<void>;
  startTurn(session: SessionHandle, request: TurnRequest): Promise<TurnHandle>;
  steerTask(turn: TurnHandle, identity: ExecutionIdentity, prompt: string): Promise<SteerResult>;
  interruptTurn(turn: TurnHandle, identity: ExecutionIdentity): Promise<void>;
}
