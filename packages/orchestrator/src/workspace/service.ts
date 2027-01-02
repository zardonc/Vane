import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { sameExecutionIdentity, type ExecutionIdentity, type OwnedRuntime, type RuntimePlatformPort } from '@vane/agent-gateway';
import type { RuntimeStore, SupportingRecord } from '../store/runtime-store.js';
import type { ManagedTask } from '../tasks/task-service.js';
import type { SetupPlan, WorkspaceConfirmation, WorkspacePort, WorkspacePrepare, WorkspaceRecord } from './types.js';
import type { DeliveryRecord } from './delivery-types.js';
import { stoppedProof, git as privateGit } from './delivery-git.js';

const execute=promisify(execFile),digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export interface WorkspaceLease { release():Promise<void>; onLost(listener:()=>void):void }
export interface WorkspaceLocks { acquire(path:string,signal?:AbortSignal):Promise<WorkspaceLease> }
export interface SetupAuthorization {
  readonly platform:NodeJS.Platform; readonly implementationVersion:string; readonly evidenceId:string;
  readonly controlledStart:true; readonly ownership:true; readonly physicalStop:true;
  readonly approvalId:string; readonly command:string; readonly args:readonly string[];
  readonly idempotencyKey?:string;
}
export interface WorkspaceOptions {
  readonly locks:WorkspaceLocks; readonly runtime?:RuntimePlatformPort;
  /** The trusted application resolves approval/receipt bindings; request booleans are never evidence. */
  readonly authorizeSetup?:(setup:SetupPlan,workspace:WorkspaceRecord)=>Promise<SetupAuthorization|undefined>;
  readonly checkpoint?:(workspace:WorkspaceRecord)=>Promise<void>;
  readonly acquireVerify?:(workspace:WorkspaceRecord,signal?:AbortSignal)=>Promise<{release():void}>;
}
async function exists(path:string){try{await lstat(path);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}}
async function noLinks(path:string):Promise<void> {
  for(let current=resolve(path);;current=dirname(current)){
    if(await exists(current)){const stat=await lstat(current);if(stat.isSymbolicLink())throw new Error('WORKSPACE_LINK_UNSUPPORTED');}
    if(dirname(current)===current)break;
  }
}
async function directoryOrMissing(path:string):Promise<void>{
  if(await exists(path)&&!(await lstat(path)).isDirectory())throw new Error('WORKSPACE_METADATA_INVALID');
}
async function identity(path:string):Promise<string>{await noLinks(path);const stat=await lstat(path,{bigint:true});
  if(!stat.isDirectory()&&!stat.isFile())throw new Error('WORKSPACE_ENTITY_UNSUPPORTED');
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
function safeId(value:string){if(!/^[a-zA-Z0-9_-]{1,64}$/.test(value))throw new Error('WORKSPACE_INVALID_ID');}
function within(root:string,path:string){const tail=relative(root,path);return tail!==''&&!tail.startsWith(`..${sep}`)&&tail!=='..'&&!isAbsolute(tail);}
async function canonicalPath(path:string):Promise<string>{
  const absolute=resolve(path);let ancestor=absolute;
  // Resolve existing ancestors too, so a not-yet-created root uses native casing/aliases.
  while(!await exists(ancestor)&&dirname(ancestor)!==ancestor)ancestor=dirname(ancestor);
  return resolve(await realpath(ancestor),relative(ancestor,absolute));
}
async function git(cwd:string,args:readonly string[],signal?:AbortSignal):Promise<string>{
  const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  const result=await execute('git',['-c','gc.auto=0','-c','maintenance.auto=0','-c','core.hooksPath=','-c','core.fsmonitor=false','-C',cwd,...args],
    {encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024,timeout:30000,...(signal?{signal}:{}),env:{...environment,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
  return result.stdout;
}
async function optionalGit(cwd:string,args:readonly string[],signal?:AbortSignal){try{return await git(cwd,args,signal);}catch(error){if((error as {code?:number}).code===1)return '';throw error;}}
async function atomic(path:string,value:WorkspaceRecord){
  const temporary=`${path}.${randomUUID()}.tmp`,file=await open(temporary,'wx',0o600);
  try{await file.writeFile(JSON.stringify(value));await file.sync();}finally{await file.close();}
  await rename(temporary,path);
  // Windows does not expose directory fsync through Node; file data is synced before atomic replacement.
  if(process.platform!=='win32'){const directory=await open(dirname(path),'r');try{await directory.sync();}finally{await directory.close();}}
}

/** Five-step preparation backed by the daemon's durable RuntimeStore. No Agent dispatch is inferred. */
export class WorkspaceService implements WorkspacePort {
  private readonly leases=new Map<string,WorkspaceLease>();
  private readonly stopped=new Map<string,ExecutionIdentity>();
  private readonly active=new Set<string>();
  private readonly lost=new Set<string>();
  private readonly executionLost=new Map<string,Set<()=>void>>();
  private readonly runtimes=new Map<string,OwnedRuntime>();
  private readonly verifyLeases=new Map<string,{release():void}>();
  private readonly controllers=new Map<string,AbortController>();
  private readonly completions=new Map<string,Promise<void>>();
  private closing=false;
  private closingPromise:Promise<void>|undefined;
  constructor(private readonly store:RuntimeStore,private readonly options:WorkspaceOptions){}
  get(id:string){return this.store.getWorkspace(id);}
  list(taskId?:string){return this.store.listWorkspaces(taskId);}
  onExecutionLost(id:string,listener:()=>void):()=>void{
    const listeners=this.executionLost.get(id)??new Set();listeners.add(listener);this.executionLost.set(id,listeners);
    if(this.lost.has(id))listener();return ()=>{listeners.delete(listener);if(!listeners.size)this.executionLost.delete(id);};
  }
  /** The live native reservation, physical directory and mutable boundaries are mandatory. */
  async validateExecution(confirmation:WorkspaceConfirmation,signal?:AbortSignal):Promise<WorkspaceRecord>{
    const record=await this.reconcile(confirmation.workspaceId,signal);
    if(record.phase!=='ready'||record.ownership!=='managed'||record.mode!=='worktree'||!this.leases.has(record.id)
      ||record.cwd!==confirmation.cwd||record.baselineSha!==confirmation.baselineSha||record.cwd!==confirmation.writeBoundary
      ||record.payload.execution&&record.payload.execution.phase!=='idle'||record.payload.delivery)throw new Error('WORKSPACE_EXECUTION_BLOCKED');
    await this.verifyMutableIsolation(record);await this.verifyPins(record);this.current(record);return record;
  }
  async reserveExecution(record:WorkspaceRecord,identity:ExecutionIdentity,protectedDigest:string):Promise<WorkspaceRecord>{
    if(record.phase!=='ready'||record.taskId!==this.store.getTask(record.taskId)?.id||identity.workspaceId!==record.id
      ||record.payload.execution&&record.payload.execution.phase!=='idle'||record.payload.delivery)throw new Error('WORKSPACE_EXECUTION_BLOCKED');
    this.stopped.delete(record.id);
    return this.save(record,{ownerEpoch:identity.runEpoch,ownerIncarnation:identity.ownerIncarnation,runId:identity.runId,
      payload:{...record.payload,execution:{phase:'reserved',identity,protectedDigest}}},{identity,phase:'pending'});
  }
  async finalizeExecution(record:WorkspaceRecord,identity:ExecutionIdentity):Promise<WorkspaceRecord>{
    const run=this.store.getRun(identity.runId);
    if(!run||run.taskId!==record.taskId||!sameExecutionIdentity(run.identity,identity)||run.status!=='starting'
      ||record.payload.execution?.phase!=='reserved'||!sameExecutionIdentity(record.payload.execution.identity,identity))throw new Error('WORKSPACE_FINALIZE_BINDING');
    await this.verifyEntity(record);if(!await this.registered(record))throw new Error('WORKSPACE_DIRECTORY_MISSING');await this.verifyMutableIsolation(record);
    for(const name of ['.vane-tmp','.vane-cache','.vane-data','.vane-build']){await noLinks(join(record.cwd,name));await mkdir(join(record.cwd,name),{recursive:true});}
    return this.save(record,{payload:{...record.payload,execution:{...record.payload.execution,phase:'finalized'}}},{identity,phase:'sending'});
  }
  async settleExecution(record:WorkspaceRecord,identity:ExecutionIdentity,stopped:boolean):Promise<void>{
    if(!record.payload.execution||!sameExecutionIdentity(record.payload.execution.identity,identity))throw new Error('WORKSPACE_STALE_OWNER');
    let valid=stopped;
    try{await this.verifyEntity(record);valid=valid&&await this.registered(record);await this.verifyMutableIsolation(record);}catch{valid=false;}
    await this.save(record,{phase:valid?'ready':'preserved',payload:{...record.payload,execution:{...record.payload.execution,phase:valid?'idle':'unknown'}},
      ...(valid?{}:{error:'WORKSPACE_EXECUTION_STOP_OR_DRIFT_UNCONFIRMED'})});
    if(!valid)throw new Error('WORKSPACE_EXECUTION_STOP_OR_DRIFT_UNCONFIRMED');
    this.stopped.set(record.id,identity);
  }
  /** No persisted idle flag or caller boolean grants freeze/recycle authority. The live owner keeps its native lock. */
  async assertStopped(record:WorkspaceRecord,owner:ExecutionIdentity):Promise<void>{
    await this.proveStopped(record,owner);
    const sidecar=await this.readSidecar(record);
    await this.reconcileDeliverySidecar(record,sidecar);
  }
  private async readSidecar(record:WorkspaceRecord):Promise<WorkspaceRecord>{
    let value:unknown;
    try{value=JSON.parse(await readFile(this.sidecar(record),'utf8'));}catch{throw new Error('WORKSPACE_SIDECAR_CHANGED');}
    if(!value||typeof value!=='object'||Array.isArray(value)||!('payload' in value)||!value.payload
      ||typeof value.payload!=='object'||Array.isArray(value.payload))throw new Error('WORKSPACE_SIDECAR_CHANGED');
    return value as WorkspaceRecord;
  }
  private async proveStopped(record:WorkspaceRecord,owner:ExecutionIdentity):Promise<void>{
    this.current(record);
    if(record.payload.execution?.phase!=='idle'||!sameExecutionIdentity(record.payload.execution.identity,owner))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    const stopped=this.stopped.get(record.id);
    if(!stopped){
      // Reacquire the same permanent reservation before inspecting old native ownership. Never release it between proof and freeze.
      await this.acquire(record);
      if(!this.options.runtime||!record.payload.execution||!sameExecutionIdentity(record.payload.execution.identity,owner))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
      await stoppedProof(this.options.runtime,join(record.controlRoot,'.meta','runtime',`${record.id}.json`),owner).catch(()=>{throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');});
      this.stopped.set(record.id,owner);
    }
    if(!this.leases.has(record.id)||!this.stopped.has(record.id)||!sameExecutionIdentity(this.stopped.get(record.id)!,owner)
      ||record.payload.execution?.phase!=='idle'||!sameExecutionIdentity(record.payload.execution.identity,owner))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    await this.verifyEntity(record);if(!await this.registered(record))throw new Error('WORKSPACE_BACKLINK_CHANGED');
    await this.verifyPins(record);
  }
  private approvalTransition(prior:DeliveryRecord,approved:DeliveryRecord):boolean{
    const {approval,...published}=approved,manifest=prior.manifest;
    return ['verified','pending'].includes(prior.phase)&&approved.phase==='approved'&&!!approval&&!!manifest
      &&typeof approval.approvalRequestId==='string'&&!!approval.approvalRequestId.trim()
      &&typeof approval.note==='string'&&!!approval.note.trim()&&sameExecutionIdentity(approval.identity,prior.identity)
      &&approval.artifactId===prior.artifactId&&approval.manifestSha256===prior.manifestSha256
      &&approval.targetSha===manifest.targetSha&&approval.targetFilesDigest===manifest.targetFilesDigest
      &&JSON.stringify({...published,phase:prior.phase})===JSON.stringify(prior);
  }
  private async reconcileDeliverySidecar(record:WorkspaceRecord,sidecar:WorkspaceRecord):Promise<void>{
    if(JSON.stringify(sidecar)===JSON.stringify(record))return;
    const ledger=record.payload.delivery,published=sidecar.payload.delivery;
    if(record.phase!=='ready'||!ledger||!published||record.payload.execution?.phase!=='idle'
      ||JSON.stringify({...sidecar,payload:{...sidecar.payload,delivery:ledger}})!==JSON.stringify(record))throw new Error('WORKSPACE_SIDECAR_CHANGED');
    if(this.approvalTransition(published,ledger)){
      const saved=this.store.getAttentionItem(`delivery-approval:${ledger.approval!.approvalRequestId}`),task=this.store.getTask(record.taskId) as ManagedTask|undefined;
      if(saved?.taskId!==record.taskId||saved.data.kind!=='delivery_approval'||saved.data.workspaceId!==record.id
        ||JSON.stringify(saved.data.result)!==JSON.stringify(ledger)||task?.state!=='done'
        ||task.resource.status!=='idle'||task.stopStatus!=='confirmed'||!task.dispatch||!sameExecutionIdentity(task.dispatch.identity,ledger.identity)
        ||task.requirementRevision!==ledger.identity.requirementRevision
        ||!task.handoff.verified.some(item=>{if(!item||typeof item!=='object')return false;const receipt=item as Record<string,unknown>,approval=ledger.approval!;
          return receipt.kind==='artifact_delivery_approval'&&receipt.approvalRequestId===approval.approvalRequestId&&receipt.manifestSha256===approval.manifestSha256
            &&receipt.artifactId===approval.artifactId&&receipt.targetSha===approval.targetSha&&receipt.targetFilesDigest===approval.targetFilesDigest
            &&receipt.note===approval.note&&!!receipt.identity&&sameExecutionIdentity(receipt.identity as ExecutionIdentity,approval.identity);
        }))throw new Error('WORKSPACE_DELIVERY_PUBLICATION_UNRESOLVED');
    }else if(this.approvalTransition(ledger,published)){
      // The sidecar cannot approve. Roll back only a known publication boundary, retaining the verified artifact and any other workspace's winner.
      const saved=this.store.getAttentionItem(`delivery-approval:${published.approval!.approvalRequestId}`);
      if(saved&&(saved.data.kind!=='delivery_approval'||saved.data.workspaceId===record.id))throw new Error('WORKSPACE_DELIVERY_PUBLICATION_UNRESOLVED');
    }else throw new Error('WORKSPACE_SIDECAR_CHANGED');
    const owner=record.payload.execution.identity;await this.proveStopped(record,owner);
    if(!this.options.runtime)throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    await stoppedProof(this.options.runtime,join(record.controlRoot,'.meta','runtime',`${record.id}.json`),owner);
    this.current(record);
    if(JSON.stringify(await this.readSidecar(record))!==JSON.stringify(sidecar))throw new Error('WORKSPACE_SIDECAR_CHANGED');
    await atomic(this.sidecar(record),record);
  }
  async saveDelivery(record:WorkspaceRecord,delivery:DeliveryRecord,phase:WorkspaceRecord['phase']=record.phase):Promise<WorkspaceRecord>{
    if(!this.leases.has(record.id))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    return this.save(record,{phase,payload:{...record.payload,delivery}});
  }
  async saveDeliveryTask(record:WorkspaceRecord,delivery:DeliveryRecord,task:ManagedTask,nextTask:ManagedTask,approval?:SupportingRecord):Promise<WorkspaceRecord>{
    this.current(record);if(!this.leases.has(record.id))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    const next={...record,payload:{...record.payload,delivery}};
    if(!approval)await atomic(this.sidecar(record),next);
    if(!this.store.casWorkspaceTask(record,next,task,nextTask,approval))throw new Error('DELIVERY_TASK_CAS_FAILED');
    if(approval)await atomic(this.sidecar(record),next);return next;
  }
  async refreshStopped(record:WorkspaceRecord,owner:ExecutionIdentity){
    await this.assertStopped(record,owner);if(!this.options.runtime)throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
    await stoppedProof(this.options.runtime,join(record.controlRoot,'.meta','runtime',`${record.id}.json`),owner);
  }
  async withGitLock<T>(record:WorkspaceRecord,action:()=>Promise<T>):Promise<T>{
    const lease=await this.options.locks.acquire(record.commonDir);
    try{this.current(record);return await action();}finally{await lease.release();}
  }
  /** Called only after Git confirmed managed unregister; permanent reservation entities are never deleted. */
  async releaseRemoved(record:WorkspaceRecord):Promise<void>{
    this.current(record);if(record.phase!=='removed')throw new Error('WORKSPACE_NOT_REMOVED');
    const lease=this.leases.get(record.id);if(lease){await lease.release();this.leases.delete(record.id);}this.stopped.delete(record.id);
  }
  private sidecar(record:WorkspaceRecord){return join(record.controlRoot,'.meta','workspaces',`${record.id}.json`);}
  private current(record:WorkspaceRecord){
    if(this.lost.has(record.id)||JSON.stringify(this.get(record.id))!==JSON.stringify(record))throw new Error('WORKSPACE_STALE_OWNER');
  }
  private async save(record:WorkspaceRecord,changes:Partial<WorkspaceRecord>,execution?:{identity:ExecutionIdentity;phase:'pending'|'sending'}):Promise<WorkspaceRecord>{
    this.current(record);const next={...record,...changes};
    await atomic(this.sidecar(record),next);
    if(!(execution?this.store.casWorkspaceExecution(record,next,execution.identity,execution.phase):this.store.casWorkspace(record,next)))throw new Error('WORKSPACE_STALE_OWNER');
    await this.options.checkpoint?.(next);return next;
  }
  private async acquire(record:WorkspaceRecord,signal?:AbortSignal){
    if(this.leases.has(record.id)){this.current(record);return;}
    const lease=await this.options.locks.acquire(record.reservationPath,signal);
    lease.onLost(()=>{this.lost.add(record.id);for(const listener of this.executionLost.get(record.id)??[])listener();});this.leases.set(record.id,lease);this.current(record);
  }
  async prepare(request:WorkspacePrepare,signal?:AbortSignal):Promise<WorkspaceRecord>{
    if(this.closing)throw new Error('WORKSPACE_SERVICE_CLOSED');
    safeId(request.workspaceId);safeId(request.operationId);
    if(this.active.has(request.workspaceId))throw new Error('WORKSPACE_BUSY');
    const previous=this.get(request.workspaceId);
    if(previous){if(previous.lastOpId!==request.operationId||previous.taskId!==request.taskId||previous.payload.selectedCommit!==request.selectedCommit
      ||JSON.stringify(previous.payload.setup)!==JSON.stringify(request.setup)||JSON.stringify(previous.payload.configuration??[])!==JSON.stringify(request.configuration??[])
      ||resolve(previous.sourceCwd)!==resolve(request.sourceCwd)||resolve(previous.controlRoot)!==resolve(request.controlRoot))throw new Error('WORKSPACE_OPERATION_UNRESOLVED');
      return this.reconcile(previous.id,signal);}
    if(!this.store.getTask(request.taskId))throw new Error('WORKSPACE_TASK_REQUIRED');
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(request.selectedCommit))throw new Error('WORKSPACE_LOCAL_COMMIT_REQUIRED');
    await noLinks(request.sourceCwd);const source=await realpath(request.sourceCwd);
    if(!await exists(join(source,'.git')))throw new Error('WORKSPACE_DOWNGRADE_NON_GIT');
    if(!(await optionalGit(source,['rev-parse','--verify','--quiet','HEAD'],signal)).trim())throw new Error('WORKSPACE_DOWNGRADE_UNBORN');
    await noLinks(request.controlRoot);
    const requestedRoot=await canonicalPath(request.controlRoot);
    const commonDir=await realpath(resolve(source,(await git(source,['rev-parse','--git-common-dir'],signal)).trim()));
    if([source,commonDir].some(root=>relative(root,requestedRoot)===''||within(root,requestedRoot)))throw new Error('WORKSPACE_ROOT_INSIDE_REPOSITORY');
    await this.preflight(source,request.selectedCommit,signal);
    const metadataPaths=[requestedRoot,join(requestedRoot,'.meta'),join(requestedRoot,'.meta','.reservations'),join(requestedRoot,'.meta','workspaces'),join(requestedRoot,'.meta','runtime')];
    for(const path of metadataPaths){await noLinks(path);await directoryOrMissing(path);}
    await mkdir(requestedRoot,{recursive:true});const controlRoot=await realpath(requestedRoot);
    await mkdir(join(controlRoot,'.meta','.reservations'),{recursive:true});await noLinks(join(controlRoot,'.meta','.reservations'));
    await mkdir(join(controlRoot,'.meta','workspaces'),{recursive:true});await mkdir(join(controlRoot,'.meta','runtime'),{recursive:true});
    await noLinks(join(controlRoot,'.meta','workspaces'));await noLinks(join(controlRoot,'.meta','runtime'));
    const cwd=join(controlRoot,request.workspaceId),rootIdentity=await identity(controlRoot),repoKey=await identity(commonDir);
    const reservationPath=join(controlRoot,'.meta','.reservations',`${digest(`${repoKey}:${cwd.normalize('NFC')}`)}.lock`);
    try{const file=await open(reservationPath,'wx',0o600);await file.sync();await file.close();}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    await noLinks(reservationPath);if(!(await lstat(reservationPath)).isFile())throw new Error('WORKSPACE_RESERVATION_INVALID');
    const external=(await lstat(join(source,'.git'))).isFile();
    const record:WorkspaceRecord={id:request.workspaceId,taskId:request.taskId,mode:external?'read_only':'worktree',ownership:external?'external':'managed',sourceCwd:source,
      cwd:external?source:cwd,controlRoot,rootIdentity,repoKey,commonDir,baseHeadSha:(await git(source,['rev-parse','HEAD'],signal)).trim(),baselineSha:request.selectedCommit,
      expectedHeadSha:request.selectedCommit,lastOpId:request.operationId,phase:'intent',ownerEpoch:1,ownerIncarnation:request.setup?.identity.ownerIncarnation??randomUUID(),reservationPath,
      setupStatus:request.setup?'pending':'not_required',payload:{selectedCommit:request.selectedCommit,...(request.setup?{setup:request.setup}:{}),...(request.configuration?{configuration:request.configuration}:{})}};
    this.store.beginWorkspace(record);
    return this.advance(record,false,signal);
  }
  async reconcile(id:string,signal?:AbortSignal):Promise<WorkspaceRecord>{
    if(this.closing)throw new Error('WORKSPACE_SERVICE_CLOSED');
    const record=this.get(id);if(!record)throw new Error('WORKSPACE_NOT_FOUND');return this.advance(record,!this.leases.has(id),signal);
  }
  private async preflight(source:string,commit:string,signal?:AbortSignal){
    const [typeRes,sparseRes,treeRes]=await Promise.allSettled([
      git(source,['cat-file','-t',commit],signal),
      optionalGit(source,['config','--get','core.sparseCheckout'],signal),
      git(source,['ls-tree','-r','-z',commit],signal),
    ]);
    if(typeRes.status==='rejected')throw typeRes.reason;
    if(typeRes.value.trim()!=='commit')throw new Error('WORKSPACE_LOCAL_COMMIT_REQUIRED');
    if(sparseRes.status==='rejected')throw sparseRes.reason;
    if(sparseRes.value.trim()==='true')throw new Error('WORKSPACE_DOWNGRADE_FILTER_OR_SPARSE');
    if(treeRes.status==='rejected')throw treeRes.reason;
    const entries=treeRes.value.split('\0').filter(Boolean);
    if(entries.some(entry=>entry.startsWith('120000 ')||entry.startsWith('160000 ')))throw new Error('WORKSPACE_DOWNGRADE_LINK_OR_SUBMODULE');
    const paths=entries.map(entry=>entry.slice(entry.indexOf('\t')+1));
    for(let offset=0;offset<paths.length;offset+=100){
      const attributes=(await git(source,['check-attr',`--source=${commit}`,'-z','--all','--',...paths.slice(offset,offset+100)],signal)).split('\0');
      for(let index=0;index+2<attributes.length;index+=3)
        if(['filter','working-tree-encoding'].includes(attributes[index+1]!)&&!['unset','unspecified'].includes(attributes[index+2]!))throw new Error('WORKSPACE_DOWNGRADE_LFS_OR_FILTER');
    }
    // Only inspect working-tree status and LFS content after check-attr rejects active filters.
    const [grepRes,statusRes]=await Promise.allSettled([
      optionalGit(source,['grep','-I','-l','-z','-E','^version https://git-lfs.github.com/spec/v1$',commit],signal),
      git(source,['status','--porcelain=v1','-z','--untracked-files=all'],signal),
    ]);
    if(grepRes.status==='rejected')throw grepRes.reason;
    const pointers=grepRes.value.split('\0').filter(Boolean);
    for(const pointer of pointers)if((await git(source,['show',pointer],signal)).startsWith('version https://git-lfs.github.com/spec/v1\n'))throw new Error('WORKSPACE_DOWNGRADE_LFS_OR_FILTER');
    if(statusRes.status==='rejected')throw statusRes.reason;
    if(statusRes.value.length)throw new Error('WORKSPACE_DOWNGRADE_DIRTY');
  }
  private async verifyEntity(record:WorkspaceRecord){
    this.current(record);
    if(await identity(record.controlRoot)!==record.rootIdentity||await identity(record.commonDir)!==record.repoKey)throw new Error('WORKSPACE_ROOT_OR_REPOSITORY_REPLACED');
    await noLinks(this.sidecar(record));await noLinks(record.reservationPath);
    if(record.directoryIdentity&&await identity(record.cwd)!==record.directoryIdentity)throw new Error('WORKSPACE_DIRECTORY_REPLACED');
  }
  private async registered(record:WorkspaceRecord,signal?:AbortSignal){
    if(!await exists(record.cwd))return false;
    await noLinks(record.cwd);const marker=join(record.cwd,'.git');
    if(!await exists(marker)||!(await lstat(marker)).isFile())throw new Error('WORKSPACE_UNKNOWN_DIRECTORY');
    const [revRes,invRes]=await Promise.allSettled([
      git(record.cwd,['rev-parse','--git-common-dir','--git-dir','HEAD','--symbolic-full-name','HEAD'],signal),
      git(record.sourceCwd,['worktree','list','--porcelain','-z'],signal),
    ]);
    if(revRes.status==='rejected'){
      if((await optionalGit(record.cwd,['symbolic-ref','--quiet','HEAD'],signal)).trim())throw new Error('WORKSPACE_USER_BRANCH_ATTACHED');
      throw revRes.reason;
    }
    const lines=revRes.value.replace(/\r?\n$/,'').split(/\r?\n/);
    if(lines.length!==4)throw new Error('WORKSPACE_BACKLINK_OR_HEAD_CHANGED');
    const [rawCommon,rawGitDir,headSha,symbolicHead]=lines;
    const common=await realpath(resolve(record.cwd,rawCommon!.trim()));
    if(symbolicHead!.trim()!=='HEAD')throw new Error('WORKSPACE_USER_BRANCH_ATTACHED');
    if(common!==record.commonDir||headSha!.trim()!==record.baselineSha)throw new Error('WORKSPACE_BACKLINK_OR_HEAD_CHANGED');
    if(invRes.status==='rejected')throw invRes.reason;
    const inventory=invRes.value;
    if(!inventory.split('\0').includes(`worktree ${record.cwd.replaceAll('\\','/')}`)&&!inventory.split('\0').includes(`worktree ${record.cwd}`))throw new Error('WORKSPACE_REGISTRATION_UNKNOWN');
    const gitDir=await realpath(resolve(record.cwd,rawGitDir!.trim()));
    const backlink=(await readFile(join(gitDir,'gitdir'),'utf8')).trim();
    if(await realpath(backlink)!==await realpath(marker))throw new Error('WORKSPACE_BACKLINK_CHANGED');
    return true;
  }
  private async pin(record:WorkspaceRecord,name:string,signal?:AbortSignal){
    const ref=`refs/vane/${name}`,existing=(await optionalGit(record.sourceCwd,['rev-parse','--verify','--quiet',ref],signal)).trim();
    await noLinks(join(record.commonDir,ref));if((await optionalGit(record.sourceCwd,['symbolic-ref','--quiet',ref],signal)).trim())throw new Error('WORKSPACE_PIN_CHANGED');
    if(existing&&existing!==record.baselineSha)throw new Error('WORKSPACE_PIN_CHANGED');
    if(!existing)await privateGit(record.sourceCwd,['update-ref','--no-deref','--stdin'],Buffer.from(`create ${ref} ${record.baselineSha}\n`),undefined,signal);
  }
  private async verifyPins(record:WorkspaceRecord){
    const refs=[`refs/vane/baselines/${record.lastOpId}`,`refs/vane/runs/${record.id}`];
    for(const ref of refs)await noLinks(join(record.commonDir,ref));
    const [pinsRes,typeRes]=await Promise.allSettled([
      git(record.sourceCwd,['for-each-ref','--format=%(refname):%(objectname):%(symref)',...refs]),
      git(record.sourceCwd,['cat-file','-t',record.baselineSha]),
    ]);
    if(pinsRes.status==='rejected')throw pinsRes.reason;
    const pins=pinsRes.value.split('\n');
    for(const ref of refs){
      const matches=pins.filter(line=>line.startsWith(ref+':')),[,sha,symbolic]=matches[0]?.split(':')??[];
      if(matches.length!==1||sha!==record.baselineSha||symbolic)throw new Error('WORKSPACE_PIN_CHANGED');
    }
    if(typeRes.status==='rejected')throw typeRes.reason;
    if(typeRes.value.trim()!=='commit')throw new Error('WORKSPACE_PIN_UNREACHABLE');
  }
  private async materialize(record:WorkspaceRecord,signal?:AbortSignal){
    // Refuse foreign/changed files at every partial checkout replay. Git hashes normalize supported EOLs.
    const entries=(await git(record.sourceCwd,['ls-tree','-r','-z',record.baselineSha],signal)).split('\0').filter(Boolean);
    const files=new Map(entries.map(entry=>{const separator=entry.indexOf('\t');return [entry.slice(separator+1),entry.slice(0,separator).split(' ')[2]!];}));
    const walk=async(directory:string):Promise<void>=>{for(const item of await readdir(directory,{withFileTypes:true})){
      if(directory===record.cwd&&item.name==='.git')continue;
      const path=join(directory,item.name);await noLinks(path);
      if(item.isDirectory()){await walk(path);continue;}
      const key=relative(record.cwd,path).replaceAll('\\','/');
      if(!item.isFile()||!files.has(key)||(await git(record.cwd,['hash-object',`--path=${key}`,path],signal)).trim()!==files.get(key))throw new Error('WORKSPACE_MATERIALIZATION_DRIFT');
    }};await walk(record.cwd);
    await git(record.cwd,['read-tree','--reset',record.baselineSha],signal);
    await git(record.cwd,['checkout-index','--all','--force'],signal);
    if((await git(record.cwd,['status','--porcelain=v1','-z','--untracked-files=all'],signal)).length)throw new Error('WORKSPACE_MATERIALIZATION_INCOMPLETE');
  }
  private async configure(record:WorkspaceRecord){
    for(const file of record.payload.configuration??[]){
      if(!file||isAbsolute(file)||file.split(/[\\/]/).some(part=>part==='..'||part==='.git'||part==='node_modules'))throw new Error('WORKSPACE_CONFIGURATION_INVALID');
      const source=join(record.sourceCwd,file),destination=join(record.cwd,file);
      if(!within(record.sourceCwd,source)||!within(record.cwd,destination))throw new Error('WORKSPACE_CONFIGURATION_INVALID');
      await noLinks(source);await noLinks(destination);
      if(!(await lstat(source)).isFile()||(await optionalGit(record.sourceCwd,['ls-files','--error-unmatch','--',file])).trim())throw new Error('WORKSPACE_CONFIGURATION_NOT_IGNORED');
      await git(record.sourceCwd,['check-ignore','--quiet','--',file]);
      await mkdir(dirname(destination),{recursive:true});
      if(await exists(destination)){if(!(await readFile(source)).equals(await readFile(destination)))throw new Error('WORKSPACE_CONFIGURATION_DRIFT');}
      else await copyFile(source,destination,constants.COPYFILE_EXCL);
    }
  }
  private async verifyMutableIsolation(record:WorkspaceRecord){
    const visited=new Set<string>();
    const walk=async(path:string):Promise<void>=>{
      const canonical=await realpath(path);if(canonical!==record.cwd&&!within(record.cwd,canonical))throw new Error('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');
      if(visited.has(canonical))return;visited.add(canonical);
      const stat=await lstat(canonical);if(stat.isFile()){if(stat.nlink!==1)throw new Error('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');return;}
      if(!stat.isDirectory())throw new Error('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');
      for(const item of await readdir(canonical)){if(canonical===record.cwd&&item==='.git')continue;await walk(join(canonical,item));}
    };await walk(record.cwd);
  }
  private async advance(initial:WorkspaceRecord,recovery:boolean,signal?:AbortSignal):Promise<WorkspaceRecord>{
    if(this.active.has(initial.id))throw new Error('WORKSPACE_BUSY');this.active.add(initial.id);let record=initial;
    const controller=new AbortController();this.controllers.set(initial.id,controller);
    signal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    let complete!:()=>void;this.completions.set(initial.id,new Promise<void>(resolve=>{complete=resolve;}));
    try{
      await this.verifyEntity(record);await this.acquire(record,signal);await this.verifyEntity(record);
      if(await exists(this.sidecar(record))){
        const sidecar=await this.readSidecar(record);
        for(const key of ['id','taskId','lastOpId','cwd','controlRoot','rootIdentity','repoKey','baselineSha','reservationPath'] as const)
          if(sidecar[key]!==record[key])throw new Error('WORKSPACE_SIDECAR_MISMATCH');
        if(sidecar.ownerEpoch>record.ownerEpoch||sidecar.ownerIncarnation!==record.ownerIncarnation)throw new Error('WORKSPACE_STALE_OWNER');
        if(sidecar.payload.execution&&sidecar.payload.execution.phase!=='idle'&&JSON.stringify(sidecar.payload.execution)!==JSON.stringify(record.payload.execution))throw new Error('WORKSPACE_EXECUTION_SIDECAR_UNRESOLVED');
        if(sidecar.setupStatus==='running'||sidecar.setupStatus==='unknown')record=await this.save(record,{setupStatus:'unknown',phase:'preserved',error:record.error??'WORKSPACE_SETUP_UNKNOWN'});
        if(sidecar.directoryIdentity&&record.directoryIdentity===undefined){
          if(await identity(record.cwd)!==sidecar.directoryIdentity)throw new Error('WORKSPACE_DIRECTORY_REPLACED');
          record=await this.save(record,{directoryIdentity:sidecar.directoryIdentity});
        }
      }else{
        if(record.phase!=='intent'||await exists(record.cwd)&&record.ownership==='managed')throw new Error('WORKSPACE_SIDECAR_MISSING');
        await atomic(this.sidecar(record),record);
        await this.options.checkpoint?.(record);
      }
      if(recovery&&record.setupStatus!=='unknown'&&record.phase!=='setup_running'&&!record.payload.execution)record=await this.save(record,{ownerEpoch:record.ownerEpoch+1});
      if(record.ownership==='external')return await this.save(record,{phase:'preserved',directoryIdentity:await identity(record.cwd),error:'WORKSPACE_EXTERNAL_OBSERVATION_ONLY'});
      if(record.setupStatus==='unknown'||record.phase==='setup_running')return await this.reconcileSetup(record,signal);
      if(record.phase==='preserved'||record.phase==='cleanup_pending'||record.phase==='removed')return record;
      if(record.phase==='ready'){await this.verifyEntity(record);if(!await this.registered(record,signal))throw new Error('WORKSPACE_DIRECTORY_MISSING');
        await this.reconcileDeliverySidecar(record,await this.readSidecar(record));return record;}
      if(record.phase==='intent')record=await this.save(record,{phase:'occupied'});
      if(record.phase==='occupied'){
        const lock=await this.options.locks.acquire(record.commonDir,signal);
        try{
          this.current(record);await this.pin(record,`baselines/${record.lastOpId}`,signal);
          if(!await this.registered(record,signal))await git(record.sourceCwd,['worktree','add','--detach','--no-checkout',record.cwd,record.baselineSha],signal);
          await this.pin(record,`runs/${record.id}`,signal);
        }finally{await lock.release();}
        record=await this.save(record,{phase:'registered',directoryIdentity:await identity(record.cwd)});
      }
      await this.verifyEntity(record);if(!await this.registered(record,signal))throw new Error('WORKSPACE_DIRECTORY_MISSING');
      if(record.phase==='registered'){await this.materialize(record,signal);record=await this.save(record,{phase:'materialized'});}
      await this.configure(record);
      await this.verifyMutableIsolation(record);
      if(record.payload.setup&&record.setupStatus!=='succeeded')return await this.setup(record,signal);
      signal?.throwIfAborted();
      record=await this.save(record,{phase:'ready'});return record;
    }catch(error){
      // Keep both old intent and files; a stale owner must not write an error over its successor.
      const actual=this.get(record.id);
      if(actual&&actual.lastOpId===record.lastOpId&&actual.ownerEpoch===record.ownerEpoch&&actual.ownerIncarnation===record.ownerIncarnation&&!this.lost.has(record.id)){
        const next={...actual,...(actual.phase==='ready'?{phase:'preserved' as const}:{}),error:actual.error??(error instanceof Error?error.message:'WORKSPACE_PREPARATION_FAILED')};
        this.store.casWorkspace(actual,next);
      }
      throw error;
    }finally{this.active.delete(initial.id);this.controllers.delete(initial.id);this.completions.delete(initial.id);complete();}
  }
  private async authorized(record:WorkspaceRecord){
    const setup=record.payload.setup!;
    const authorization=await this.options.authorizeSetup?.(setup,record);
    return authorization&&this.options.runtime&&authorization.platform===process.platform&&authorization.implementationVersion===setup.implementationVersion
      &&authorization.evidenceId===setup.evidenceId&&authorization.controlledStart===true&&authorization.ownership===true&&authorization.physicalStop===true
      &&authorization.approvalId===setup.approvalId&&authorization.command===setup.command&&JSON.stringify(authorization.args)===JSON.stringify(setup.args)
      &&setup.identity.workspaceId===record.id&&setup.identity.runEpoch===record.ownerEpoch&&setup.identity.ownerIncarnation===record.ownerIncarnation ? authorization:undefined;
  }
  private async setup(record:WorkspaceRecord,signal?:AbortSignal):Promise<WorkspaceRecord>{
    if(!await this.authorized(record))return this.save(record,{phase:'prepared',error:record.error??'WORKSPACE_SETUP_EVIDENCE_OR_APPROVAL_REQUIRED'});
    const verify=await this.options.acquireVerify?.(record,signal);if(verify)this.verifyLeases.set(record.id,verify);
    try{for(const name of ['.vane-tmp','.vane-cache','.vane-data','.vane-build']){await noLinks(join(record.cwd,name));await mkdir(join(record.cwd,name),{recursive:true});}
      signal?.throwIfAborted();record=await this.save(record,{phase:'setup_running',setupStatus:'running'});
    }catch(error){verify?.release();this.verifyLeases.delete(record.id);throw error;}
    const setup=record.payload.setup!,runtime=await this.options.runtime!.start({operationId:setup.identity.runId,ownerIncarnation:record.ownerIncarnation,workspaceId:record.id,
      recordPath:join(record.controlRoot,'.meta','runtime',`${record.id}.json`),command:setup.command,args:setup.args,cwd:record.cwd,
      mode:'cooperative',purpose:'engineering',executionIdentity:setup.identity,discoveryRoots:[...new Set(this.list().map(workspace=>workspace.controlRoot))],cliTemporaryPaths:[join(record.cwd,'.vane-tmp')],
      env:{TMPDIR:join(record.cwd,'.vane-tmp'),TEMP:join(record.cwd,'.vane-tmp'),TMP:join(record.cwd,'.vane-tmp'),npm_config_cache:join(record.cwd,'.vane-cache'),
        XDG_CACHE_HOME:join(record.cwd,'.vane-cache'),CARGO_TARGET_DIR:join(record.cwd,'.vane-build'),npm_config_store_dir:join(record.cwd,'.vane-cache','pnpm'),
        VANE_WORKSPACE_DB:join(record.cwd,'.vane-data','workspace.db')}}).catch(error=>{verify?.release();this.verifyLeases.delete(record.id);throw error;});
    this.runtimes.set(record.id,runtime);
    try{
      // Releasing the verified suspended process is the only hook execution path.
      await runtime.release();
      let evidence=await runtime.inspect();const deadline=Date.now()+30000;let exitCode=evidence.exitCode;
      while(evidence.writerStopped!==true){
        if(signal?.aborted||typeof exitCode==='number'||Date.now()>=deadline){runtime.fence();evidence=await runtime.stop({graceMs:200,deadlineMs:5000});break;}
        await new Promise<void>(resolve=>setTimeout(resolve,20));evidence=await runtime.inspect();exitCode=evidence.exitCode;
      }
      if(evidence.writerStopped!==true)return await this.save(record,{phase:'preserved',setupStatus:'unknown',error:record.error??'WORKSPACE_STOP_UNCONFIRMED',payload:{...record.payload,setupEvidence:evidence}});
      const succeeded=!signal?.aborted&&exitCode===0;
      if(succeeded)await this.verifyMutableIsolation(record);
      record=await this.save(record,{phase:succeeded?'ready':'preserved',setupStatus:succeeded?'succeeded':'failed',payload:{...record.payload,setupEvidence:evidence},
        ...(succeeded?{}:{error:record.error??'WORKSPACE_SETUP_FAILED_OR_CANCELED'})});
      await runtime.close();this.runtimes.delete(record.id);verify?.release();this.verifyLeases.delete(record.id);return record;
    }catch(error){
      runtime.fence();let evidence;try{evidence=await runtime.stop({graceMs:200,deadlineMs:5000});}catch{/* Unknown keeps the owned runtime and reservation. */}
      record=await this.save(record,{phase:'preserved',setupStatus:'unknown',error:record.error??'WORKSPACE_SETUP_UNKNOWN',...(evidence?{payload:{...record.payload,setupEvidence:evidence}}:{})});
      if(evidence?.writerStopped===true){await runtime.close();this.runtimes.delete(record.id);verify?.release();this.verifyLeases.delete(record.id);}throw error;
    }
  }
  private async reconcileSetup(record:WorkspaceRecord,signal?:AbortSignal):Promise<WorkspaceRecord>{
    if(!this.options.runtime)return this.save(record,{phase:'preserved',setupStatus:'unknown',error:record.error??'WORKSPACE_SETUP_UNKNOWN'});
    const evidence=await this.options.runtime.reconcile({recordPath:join(record.controlRoot,'.meta','runtime',`${record.id}.json`),ownerIncarnation:record.ownerIncarnation,workspaceId:record.id});
    if(evidence.writerStopped!==true)return this.save(record,{phase:'preserved',setupStatus:'unknown',error:record.error??'WORKSPACE_STOP_UNCONFIRMED'});
    // A stop receipt is not successful Setup evidence. Only a verified idempotency contract permits replay.
    const authorization=await this.authorized(record);
    if(authorization?.idempotencyKey&&authorization.idempotencyKey===record.payload.setup?.idempotencyKey){
      record=await this.save(record,{phase:'prepared',setupStatus:'pending'});return this.setup(record,signal);
    }
    return this.save(record,{phase:'preserved',setupStatus:'unknown',error:record.error??'WORKSPACE_SETUP_UNKNOWN'});
  }
  close():Promise<void>{
    return this.closingPromise??=this.closeOwned().catch(error=>{this.closingPromise=undefined;throw error;});
  }
  private async closeOwned():Promise<void>{
    this.closing=true;for(const controller of this.controllers.values())controller.abort();
    await Promise.all(this.completions.values());
    for(const [id,runtime] of this.runtimes){runtime.fence();const evidence=await runtime.stop({graceMs:200,deadlineMs:5000});
      if(evidence.writerStopped!==true)throw new Error('WORKSPACE_STOP_UNCONFIRMED');await runtime.close();this.runtimes.delete(id);this.verifyLeases.get(id)?.release();this.verifyLeases.delete(id);}
    for(const [id,verify] of this.verifyLeases){if(!this.runtimes.has(id)){verify.release();this.verifyLeases.delete(id);}}
    for(const [id,lease] of this.leases){await lease.release();this.leases.delete(id);}
  }
}
