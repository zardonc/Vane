import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { sameExecutionIdentity,type ExecutionIdentity,type RuntimeStart } from '@vane/agent-gateway';
import type { ManagedTask,TaskExecutionGate } from '../tasks/task-service.js';
import type { RuntimeStore } from '../store/runtime-store.js';
import type { RunnerConfig } from '../session/types.js';
import { ResourceCoordinator,type ResourcePermit } from '../resources/coordinator.js';
import type { SetupAuthorization,WorkspaceService } from './service.js';
import type { WorkspaceRecord } from './types.js';
const execute=promisify(execFile);
export interface ProtectedGitDigests {
  readonly fullDigest:string;
  readonly metadataDigest:string;
}
/** Keep refs, the managed ledger and loose-ref metadata in one preparation boundary. */
export async function coordinatedProtectedGitDigests(workspaces:WorkspaceService,record:WorkspaceRecord,declaredRefs:readonly string[]=[],store?:RuntimeStore):Promise<ProtectedGitDigests>{
  return workspaces.withGitLock(record,()=>protectedGitDigests(record,declaredRefs,store));
}
/** Keep refs, the managed ledger and loose-ref metadata in one preparation boundary. */
export async function coordinatedProtectedGitDigest(workspaces:WorkspaceService,record:WorkspaceRecord,declaredRefs:readonly string[]=[],metadataOnly=false,store?:RuntimeStore):Promise<string>{
  return workspaces.withGitLock(record,()=>protectedGitDigest(record,declaredRefs,metadataOnly,store));
}
async function captureProtectedGitDigests(record:WorkspaceRecord,declaredRefs:readonly string[]=[],metadataOnly=false,store?:RuntimeStore):Promise<ProtectedGitDigests>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  const git=async(cwd:string,args:string[])=>(await execute('git',['-c','core.hooksPath=','-c','core.fsmonitor=false','-c','gc.auto=0','-c','maintenance.auto=0','-C',cwd,...args],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024,env:{...env,GIT_OPTIONAL_LOCKS:'0'}})).stdout;
  const [refsRes,gitDirRes,hookPathRes,lsFilesRes]=await Promise.allSettled([
    git(record.sourceCwd,['for-each-ref','--format=%(refname):%(objectname):%(symref)']),
    git(record.cwd,['rev-parse','--git-dir']),
    git(record.sourceCwd,['config','--local','--get','core.hooksPath']).catch(()=>''),
    metadataOnly?Promise.resolve(''):git(record.sourceCwd,['ls-files','--cached','--others','--exclude-standard','-z']),
  ]);
  if(refsRes.status==='rejected')throw refsRes.reason;
  const digest=createHash('sha256');
  const references=refsRes.value.split('\n');
  const lines=references.map(line=>line?line.split(':').slice(0,2).join(':'):''),allowed=[...declaredRefs],pins=new Map<string,{sha:string;error:string}>();
  // Sibling preparation and immutable delivery legitimately add common refs.
  // Exclude only exact ledger-bound values, never the whole Vane namespace.
  for(const sibling of store?.listWorkspaces()??[]){
    if(sibling.id===record.id||sibling.commonDir!==record.commonDir||sibling.ownership!=='managed')continue;
    if(sibling.payload.selectedCommit!==sibling.baselineSha)throw new Error('WORKSPACE_MANAGED_BASELINE_REF_IDENTITY');
    for(const ref of [`refs/vane/baselines/${sibling.lastOpId}`,`refs/vane/runs/${sibling.id}`]){
      const found=references.find(line=>line.startsWith(ref+':'));
      if(found){const [,value,symbolic]=found.split(':');if(value!==sibling.baselineSha||symbolic)throw new Error('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');}
      else if(!['intent','occupied','preserved'].includes(sibling.phase))throw new Error('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
      pins.set(ref,{sha:sibling.baselineSha,error:'WORKSPACE_MANAGED_BASELINE_REF_DRIFT'});allowed.push(ref);
    }
    const delivery=sibling.payload.delivery,manifest=delivery?.manifest;
    if(!delivery||!manifest||['freezing','removed'].includes(delivery.phase))continue;
    if(manifest.workspaceId!==sibling.id||manifest.taskId!==sibling.taskId||!sameExecutionIdentity(manifest.identity,delivery.identity))throw new Error('WORKSPACE_MANAGED_DELIVERY_REF_IDENTITY');
    const expected:[string,string][]=[[`refs/vane/artifacts/${delivery.artifactId}`,manifest.resultSha]];
    if(delivery.candidate)expected.push([`refs/vane/candidates/${delivery.artifactId}`,delivery.candidate.commitSha]);
    if(delivery.branch&&delivery.candidate)expected.push([delivery.branch,delivery.candidate.commitSha]);
    for(const [ref,sha] of expected){
      const found=references.find(line=>line.startsWith(ref+':'));
      if(!found)throw new Error('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');
      const [,value,symbolic]=found.split(':');if(value!==sha||symbolic)throw new Error('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');
      pins.set(ref,{sha,error:'WORKSPACE_MANAGED_DELIVERY_REF_DRIFT'});allowed.push(ref);
    }
  }
  digest.update(lines.filter(line=>!allowed.some(ref=>line.startsWith(`${ref}:`))).join('\n'));
  if(gitDirRes.status==='rejected')throw gitDirRes.reason;
  const gitDir=resolve(record.cwd,gitDirRes.value.trim());
  async function metadata(directory:string,root:'common'|'copy'|undefined):Promise<void>{
    for(const name of (await readdir(directory)).sort()){
      if(root==='common'&&['objects','logs','worktrees'].includes(name)||root==='copy'&&['index','index.lock','logs'].includes(name))continue;
      const path=join(directory,name),ref=relative(record.commonDir,path).replaceAll('\\','/');
      if(allowed.includes(ref)){
        const pin=pins.get(ref);if(pin){const stat=await lstat(path);if(!stat.isFile()||stat.nlink!==1||(await readFile(path,'utf8')).trim()!==pin.sha)throw new Error(pin.error);}
        continue;
      }
      const stat=await lstat(path);if(stat.isDirectory())await metadata(path,undefined);
      else if(stat.isFile()){if(stat.size>16*1024*1024)throw new Error('WORKSPACE_PROTECTED_METADATA_CAPACITY');digest.update(JSON.stringify([path,stat.mode,stat.nlink]));digest.update(await readFile(path));}
      else throw new Error('WORKSPACE_PROTECTED_METADATA_TYPE');
    }
  }
  await metadata(record.commonDir,'common');await metadata(gitDir,'copy');
  for(const path of [join(record.commonDir,'HEAD'),join(record.commonDir,'index'),join(record.commonDir,'config'),join(record.commonDir,'config.worktree'),join(record.commonDir,'shallow'),join(record.commonDir,'info','grafts'),join(record.commonDir,'info','exclude'),join(record.commonDir,'info','attributes'),join(record.commonDir,'objects','info','alternates'),join(record.cwd,'.git'),...['HEAD','commondir','gitdir','config.worktree'].map(name=>join(gitDir,name))]){
    digest.update(path);try{const stat=await lstat(path);if(!stat.isFile())throw new Error('WORKSPACE_PROTECTED_METADATA_TYPE');digest.update(JSON.stringify([stat.mode,stat.nlink]));digest.update(await readFile(path));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;digest.update('missing');}
  }
  async function hooks(directory:string):Promise<void>{
    let names:string[];try{names=await readdir(directory);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){digest.update('missing');return;}throw error;}
    for(const name of names.sort()){const path=join(directory,name),stat=await lstat(path);digest.update(JSON.stringify([path,stat.mode]));
      if(stat.isDirectory())await hooks(path);else if(stat.isFile())digest.update(await readFile(path));else throw new Error('WORKSPACE_PROTECTED_METADATA_LINK');}
  }
  await hooks(join(record.commonDir,'hooks'));
  if(hookPathRes.status==='rejected')throw hookPathRes.reason;
  const hookPath=hookPathRes.value.trim();if(hookPath)await hooks(resolve(record.sourceCwd,hookPath));
  const metadataDigest=digest.copy().digest('hex');
  if(metadataOnly)return {fullDigest:metadataDigest,metadataDigest};
  if(lsFilesRes.status==='rejected')throw lsFilesRes.reason;
  const paths=[...new Set(lsFilesRes.value.split('\0'))].filter(Boolean).sort();
  for(const path of paths){digest.update(path);try{const absolute=join(record.sourceCwd,path),stat=await lstat(absolute);if(!stat.isFile())throw new Error('WORKSPACE_PROTECTED_SOURCE_TYPE');digest.update(JSON.stringify([stat.mode,stat.nlink]));digest.update(await readFile(absolute));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;digest.update('missing');}}
  return {fullDigest:digest.digest('hex'),metadataDigest};
}
/** Low-level capture under the common-Git lock: detect protected main files/index,
 * common configuration and user refs. This is cooperative detection, not a sandbox. */
export async function protectedGitDigests(record:WorkspaceRecord,declaredRefs:readonly string[]=[],store?:RuntimeStore):Promise<ProtectedGitDigests>{
  return captureProtectedGitDigests(record,declaredRefs,false,store);
}
/** Low-level capture under the common-Git lock: detect protected main files/index,
 * common configuration and user refs. This is cooperative detection, not a sandbox. */
export async function protectedGitDigest(record:WorkspaceRecord,declaredRefs:readonly string[]=[],metadataOnly=false,store?:RuntimeStore):Promise<string>{
  const digests=await captureProtectedGitDigests(record,declaredRefs,metadataOnly,store);
  return metadataOnly?digests.metadataDigest:digests.fullDigest;
}
interface ApprovedLaunch {readonly runnerId:string;readonly driverType:RunnerConfig['driverType'];readonly command:string;readonly args:readonly string[]}
function sameArguments(left:readonly string[],right:readonly string[]):boolean {
  if(left.length!==right.length)return false;
  for(let index=0;index<left.length;index++)if(left[index]!==right[index])return false;
  return true;
}
interface Active {task:ManagedTask;identity:ExecutionIdentity;permit:ResourcePermit;launch:ApprovedLaunch;record?:WorkspaceRecord;unregister?:()=>void}
export class WorkspaceDispatcher implements TaskExecutionGate {
  private readonly active=new Map<string,Active>();
  constructor(private readonly store:RuntimeStore,private readonly workspaces:WorkspaceService,readonly resources:ResourceCoordinator,
    private readonly authorize?:(task:ManagedTask,workspace:WorkspaceRecord,runner:RunnerConfig)=>Promise<SetupAuthorization|undefined>){}
  private current(task:ManagedTask){const actual=this.store.getTask(task.id) as ManagedTask|undefined;
    if(!actual?.dispatch||!task.dispatch||!sameExecutionIdentity(actual.dispatch.identity,task.dispatch.identity)||actual.requirementRevision!==task.requirementRevision
      ||actual.runnerId!==task.runnerId||actual.cwd!==task.cwd||JSON.stringify(actual.workspace)!==JSON.stringify(task.workspace))throw new Error('WORKSPACE_DISPATCH_STALE_TASK');return actual;}
  private runnerMatches(active:Active):boolean {
    const runner=this.store.getRunner(active.launch.runnerId);
    const task=this.store.getTask(active.task.id) as ManagedTask|undefined;
    return !!runner?.enabled&&task?.runnerId===active.launch.runnerId
      &&runner.driverType===active.launch.driverType&&runner.command[0]===active.launch.command&&sameArguments(runner.command.slice(1),active.launch.args);
  }
  async begin(task:ManagedTask,signal:AbortSignal,onOwnershipLost?:()=>void){
    const runner=this.store.getRunner(task.runnerId);if(!runner?.enabled)throw new Error('RUNNER_DISABLED');
    const launch:ApprovedLaunch=Object.freeze({runnerId:runner.id,driverType:runner.driverType,command:runner.command[0]!,args:Object.freeze(runner.command.slice(1))});
    const identity=task.dispatch!.identity,ownerToken=JSON.stringify(identity);
    const permit=await this.resources.acquire({kind:'RunnerSlot',key:runner.id,ownerToken,deadline:Date.now()+Math.max(1,task.quotas.wallClockMs-task.elapsedMs),abort:signal,capacity:runner.maxConcurrency});
    const active:Active={task,identity,permit,launch};this.active.set(identity.runId,active);
    try{
      this.current(task);signal.throwIfAborted();
      if(task.workspace.mode!=='worktree')return;
      if(!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
      if(!task.workspace.confirmation)throw new Error('WORKSPACE_CONFIRMATION_REQUIRED');
      const record=await this.workspaces.validateExecution(task.workspace.confirmation,signal);
      if(record.taskId!==task.id||identity.workspaceId!==record.id)throw new Error('WORKSPACE_DISPATCH_BINDING');
      if(onOwnershipLost)active.unregister=this.workspaces.onExecutionLost(record.id,onOwnershipLost);
      const approval=await this.authorize?.(task,record,runner);
      if(!approval||approval.platform!==process.platform||!approval.implementationVersion||!approval.evidenceId||!approval.approvalId
        ||!approval.controlledStart||!approval.ownership||!approval.physicalStop||approval.command!==launch.command
        ||!sameArguments(approval.args,launch.args)||launch.driverType!=='codex_app_server')throw new Error('WORKSPACE_CODE_WRITE_APPROVAL_REQUIRED');
      if(!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
      const digest=await coordinatedProtectedGitDigest(this.workspaces,record,[],false,this.store);this.current(task);signal.throwIfAborted();
      active.record=await this.workspaces.reserveExecution(record,identity,digest);
      if(!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    }catch(error){if(!active.record){active.unregister?.();permit.release(ownerToken);this.active.delete(identity.runId);}throw error;}
  }
  async finalize(task:ManagedTask){
    this.current(task);const active=this.active.get(task.dispatch!.identity.runId);
    if(!active)throw new Error('WORKSPACE_DISPATCH_NOT_RESERVED');
    if(active.record&&!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    if(active.record){
      if(await coordinatedProtectedGitDigest(this.workspaces,active.record,[],false,this.store)!==active.record.payload.execution!.protectedDigest)throw new Error('WORKSPACE_PROTECTED_GIT_DRIFT');
      this.current(task);active.record=await this.workspaces.finalizeExecution(active.record,active.identity);this.current(task);
      if(!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');
    }
  }
  runtimeRequest(task:ManagedTask):RuntimeStart|undefined{
    if(task.workspace.mode!=='worktree')return;
    const active=task.dispatch&&this.active.get(task.dispatch.identity.runId);
    if(!active?.record||active.record.payload.execution?.phase!=='finalized')throw new Error('WORKSPACE_DISPATCH_NOT_FINALIZED');
    this.current(task);if(!this.runnerMatches(active))throw new Error('WORKSPACE_RUNNER_CONFIGURATION_CHANGED');const record=active.record;
    return {operationId:active.identity.runId,ownerIncarnation:active.identity.ownerIncarnation,workspaceId:record.id,executionIdentity:active.identity,
      recordPath:join(record.controlRoot,'.meta','runtime',`${record.id}.json`),command:active.launch.command,args:[...active.launch.args],cwd:record.cwd,
      mode:'cooperative',purpose:'code_write',discoveryRoots:[...new Set(this.workspaces.list().map(copy=>copy.controlRoot))],
      cliGitDependencies:{gitAdd:true,gitCommit:true,indexLock:true},cliTemporaryPaths:[join(record.cwd,'.vane-tmp')],gitMetadataPaths:[record.commonDir],
      env:{TMPDIR:join(record.cwd,'.vane-tmp'),TEMP:join(record.cwd,'.vane-tmp'),TMP:join(record.cwd,'.vane-tmp'),npm_config_cache:join(record.cwd,'.vane-cache'),
        XDG_CACHE_HOME:join(record.cwd,'.vane-cache'),CARGO_TARGET_DIR:join(record.cwd,'.vane-build'),npm_config_store_dir:join(record.cwd,'.vane-cache','pnpm'),VANE_WORKSPACE_DB:join(record.cwd,'.vane-data','workspace.db')}};
  }
  isAuthorized(request:RuntimeStart):boolean{
    const active=this.active.get(request.executionIdentity.runId);return !!active?.record&&active.record.payload.execution?.phase==='finalized'
      &&sameExecutionIdentity(request.executionIdentity,active.identity)&&request.cwd===active.record.cwd&&request.workspaceId===active.record.id
      &&request.ownerIncarnation===active.identity.ownerIncarnation&&request.operationId===active.identity.runId
      &&this.runnerMatches(active)&&request.command===active.launch.command&&sameArguments(request.args??[],active.launch.args);
  }
  async finish(task:ManagedTask,stopped:boolean){
    const active=task.dispatch&&this.active.get(task.dispatch.identity.runId);if(!active)return;
    let valid=stopped;
    try{if(active.record){valid=valid&&await coordinatedProtectedGitDigest(this.workspaces,active.record,[],false,this.store)===active.record.payload.execution!.protectedDigest;await this.workspaces.settleExecution(active.record,active.identity,valid);}}
    finally{
      // Unknown physical ownership retains both Workspace and budget/slot. No timeout grants takeover.
      if(stopped){active.unregister?.();active.permit.release(JSON.stringify(active.identity));this.active.delete(active.identity.runId);}
    }
    if(!valid)throw new Error('WORKSPACE_STOP_OR_PROTECTED_DRIFT_UNCONFIRMED');
  }
}
