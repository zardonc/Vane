import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sameExecutionIdentity,type ExecutionIdentity,type RuntimeStart } from '@vane/agent-gateway';
import type { ManagedTask,TaskExecutionGate } from '../tasks/task-service.js';
import type { RuntimeStore } from '../store/runtime-store.js';
import type { RunnerConfig } from '../session/types.js';
import { ResourceCoordinator,type ResourcePermit } from '../resources/coordinator.js';
import type { SetupAuthorization,WorkspaceService } from './service.js';
import type { WorkspaceRecord } from './types.js';
const execute=promisify(execFile);
/** Detect protected main files/index, common configuration and user refs; this is cooperative detection, not a sandbox. */
export async function protectedGitDigest(record:WorkspaceRecord):Promise<string>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  const git=async(args:string[])=>(await execute('git',['-c','core.hooksPath=','-c','gc.auto=0','-C',record.sourceCwd,...args],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024,env:{...env,GIT_OPTIONAL_LOCKS:'0'}})).stdout;
  const digest=createHash('sha256');
  digest.update(await git(['for-each-ref','--format=%(refname):%(objectname)','refs/heads','refs/tags','refs/remotes']));
  for(const path of [join(record.commonDir,'HEAD'),join(record.commonDir,'index'),join(record.commonDir,'config')]){
    digest.update(path);try{digest.update(await readFile(path));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;digest.update('missing');}
  }
  for(const path of (await git(['ls-files','-z'])).split('\0').filter(Boolean)){digest.update(path);try{digest.update(await readFile(join(record.sourceCwd,path)));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;digest.update('missing');}}
  return digest.digest('hex');
}
interface Active {task:ManagedTask;identity:ExecutionIdentity;permit:ResourcePermit;record?:WorkspaceRecord;unregister?:()=>void}
export class WorkspaceDispatcher implements TaskExecutionGate {
  private readonly active=new Map<string,Active>();
  constructor(private readonly store:RuntimeStore,private readonly workspaces:WorkspaceService,readonly resources:ResourceCoordinator,
    private readonly authorize?:(task:ManagedTask,workspace:WorkspaceRecord,runner:RunnerConfig)=>Promise<SetupAuthorization|undefined>){}
  private current(task:ManagedTask){const actual=this.store.getTask(task.id) as ManagedTask|undefined;
    if(!actual?.dispatch||!task.dispatch||!sameExecutionIdentity(actual.dispatch.identity,task.dispatch.identity)||actual.requirementRevision!==task.requirementRevision
      ||actual.cwd!==task.cwd||JSON.stringify(actual.workspace)!==JSON.stringify(task.workspace))throw new Error('WORKSPACE_DISPATCH_STALE_TASK');return actual;}
  async begin(task:ManagedTask,signal:AbortSignal,onOwnershipLost?:()=>void){
    const runner=this.store.getRunner(task.runnerId);if(!runner?.enabled)throw new Error('RUNNER_DISABLED');
    const identity=task.dispatch!.identity,ownerToken=JSON.stringify(identity);
    const permit=await this.resources.acquire({kind:'RunnerSlot',key:runner.id,ownerToken,deadline:Date.now()+Math.max(1,task.quotas.wallClockMs-task.elapsedMs),abort:signal,capacity:runner.maxConcurrency});
    const active:Active={task,identity,permit};this.active.set(identity.runId,active);
    try{
      this.current(task);signal.throwIfAborted();
      if(task.workspace.mode!=='worktree')return;
      if(!task.workspace.confirmation)throw new Error('WORKSPACE_CONFIRMATION_REQUIRED');
      const record=await this.workspaces.validateExecution(task.workspace.confirmation,signal);
      if(record.taskId!==task.id||identity.workspaceId!==record.id)throw new Error('WORKSPACE_DISPATCH_BINDING');
      if(onOwnershipLost)active.unregister=this.workspaces.onExecutionLost(record.id,onOwnershipLost);
      const approval=await this.authorize?.(task,record,runner);
      if(!approval||approval.platform!==process.platform||!approval.implementationVersion||!approval.evidenceId||!approval.approvalId
        ||!approval.controlledStart||!approval.ownership||!approval.physicalStop||approval.command!==runner.command[0]
        ||JSON.stringify(approval.args)!==JSON.stringify(runner.command.slice(1))||runner.driverType!=='codex_app_server')throw new Error('WORKSPACE_CODE_WRITE_APPROVAL_REQUIRED');
      const digest=await protectedGitDigest(record);this.current(task);signal.throwIfAborted();
      active.record=await this.workspaces.reserveExecution(record,identity,digest);
    }catch(error){if(!active.record){active.unregister?.();permit.release(ownerToken);this.active.delete(identity.runId);}throw error;}
  }
  async finalize(task:ManagedTask){
    this.current(task);const active=this.active.get(task.dispatch!.identity.runId);
    if(!active)throw new Error('WORKSPACE_DISPATCH_NOT_RESERVED');
    if(active.record){
      if(await protectedGitDigest(active.record)!==active.record.payload.execution!.protectedDigest)throw new Error('WORKSPACE_PROTECTED_GIT_DRIFT');
      this.current(task);active.record=await this.workspaces.finalizeExecution(active.record,active.identity);this.current(task);
    }
  }
  runtimeRequest(task:ManagedTask):RuntimeStart|undefined{
    if(task.workspace.mode!=='worktree')return;
    const active=task.dispatch&&this.active.get(task.dispatch.identity.runId),runner=this.store.getRunner(task.runnerId);
    if(!active?.record||!runner||active.record.payload.execution?.phase!=='finalized')throw new Error('WORKSPACE_DISPATCH_NOT_FINALIZED');
    this.current(task);const record=active.record;
    return {operationId:active.identity.runId,ownerIncarnation:active.identity.ownerIncarnation,workspaceId:record.id,executionIdentity:active.identity,
      recordPath:join(record.controlRoot,'.meta','runtime',`${record.id}.json`),command:runner.command[0]!,args:runner.command.slice(1),cwd:record.cwd,
      mode:'cooperative',purpose:'code_write',discoveryRoots:[...new Set(this.workspaces.list().map(copy=>copy.controlRoot))],
      cliGitDependencies:{gitAdd:true,gitCommit:true,indexLock:true},cliTemporaryPaths:[join(record.cwd,'.vane-tmp')],gitMetadataPaths:[record.commonDir],
      env:{TMPDIR:join(record.cwd,'.vane-tmp'),TEMP:join(record.cwd,'.vane-tmp'),TMP:join(record.cwd,'.vane-tmp'),npm_config_cache:join(record.cwd,'.vane-cache'),
        XDG_CACHE_HOME:join(record.cwd,'.vane-cache'),CARGO_TARGET_DIR:join(record.cwd,'.vane-build'),npm_config_store_dir:join(record.cwd,'.vane-cache','pnpm'),VANE_WORKSPACE_DB:join(record.cwd,'.vane-data','workspace.db')}};
  }
  isAuthorized(request:RuntimeStart):boolean{
    const active=this.active.get(request.executionIdentity.runId);return !!active?.record&&active.record.payload.execution?.phase==='finalized'
      &&sameExecutionIdentity(request.executionIdentity,active.identity)&&request.cwd===active.record.cwd&&request.workspaceId===active.record.id
      &&request.ownerIncarnation===active.identity.ownerIncarnation&&request.operationId===active.identity.runId;
  }
  async finish(task:ManagedTask,stopped:boolean){
    const active=task.dispatch&&this.active.get(task.dispatch.identity.runId);if(!active)return;
    let valid=stopped;
    try{if(active.record){valid=valid&&await protectedGitDigest(active.record)===active.record.payload.execution!.protectedDigest;await this.workspaces.settleExecution(active.record,active.identity,valid);}}
    finally{
      // Unknown physical ownership retains both Workspace and budget/slot. No timeout grants takeover.
      if(stopped){active.unregister?.();active.permit.release(JSON.stringify(active.identity));this.active.delete(active.identity.runId);}
    }
    if(!valid)throw new Error('WORKSPACE_STOP_OR_PROTECTED_DRIFT_UNCONFIRMED');
  }
}
