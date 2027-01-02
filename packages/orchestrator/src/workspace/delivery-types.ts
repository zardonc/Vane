import type { ExecutionIdentity, RuntimeEvidence, RuntimePlatformPort } from '@vane/agent-gateway';

export interface ArtifactFile {readonly path:string;readonly mode:string;readonly sha256:string;readonly size:number;readonly objectSha:string}
export interface ArtifactManifest {
  readonly schema:1;readonly artifactId:string;readonly workspaceId:string;readonly taskId:string;readonly identity:ExecutionIdentity;
  readonly baselineSha:string;readonly resultTree:string;readonly resultSha:string;readonly targetRef:string;readonly targetSha:string;
  /** SHA256 of the recursive Git tree entries at the exact target baseline. */
  readonly targetFilesDigest?:string;
  readonly requirementRevision:number;readonly requirementsDigest:string;readonly contract:'branch'|'baseline_patch';
  readonly files:readonly ArtifactFile[];readonly patchSha256:string;readonly diskDigest:string;readonly createdAt:number;
}
export interface CandidateReceipt {
  readonly targetSha:string;readonly treeSha:string;readonly commitSha:string;readonly cwd:string;
  readonly command:string;readonly args:readonly string[];readonly exitCode:number|null;readonly evidence:RuntimeEvidence;
  readonly diskDigest?:string;readonly directoryIdentity?:string;
}
export interface DeliveryRecord {
  readonly artifactId:string;readonly operationId:string;readonly phase:'freezing'|'frozen'|'verifying'|'verified'|'pending'|'approved'|'cleanup_pending'|'removed'|'preserved';
  readonly directory:string;readonly identity:ExecutionIdentity;readonly manifest?:ArtifactManifest;readonly manifestSha256?:string;
  readonly candidate?:CandidateReceipt;readonly branch?:string;readonly error?:string;readonly priorPhase?:DeliveryRecord['phase'];
  readonly protectedDigest?:string;
  readonly protectedMetadataDigest?:string;
  readonly approval?:{readonly approvalRequestId:string;readonly artifactId:string;readonly targetSha:string;readonly targetFilesDigest:string;
    readonly manifestSha256:string;readonly identity:ExecutionIdentity;readonly note:string};
}
export interface ApproveRequest {readonly workspaceId:string;readonly identity:ExecutionIdentity;readonly manifestSha256:string;readonly approvalRequestId:string;readonly note:string}
export interface FreezeRequest {readonly workspaceId:string;readonly artifactId:string;readonly identity:ExecutionIdentity;readonly targetRef:string;readonly targetSha:string}
export interface VerifyRequest {readonly workspaceId:string;readonly manifestSha256:string;readonly identity:ExecutionIdentity;readonly command:string;readonly args:readonly string[]}
export interface DeliveryOptions {
  readonly runtime:RuntimePlatformPort;
  /** Trusted host policy. HTTP requests cannot authorize a verification command. */
  readonly authorizeVerification?:(request:VerifyRequest,manifest:ArtifactManifest)=>Promise<boolean>;
  readonly checkpoint?:(phase:string,record:DeliveryRecord)=>Promise<void>;
}
