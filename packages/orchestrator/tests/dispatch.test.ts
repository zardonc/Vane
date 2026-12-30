import { execFileSync } from 'node:child_process';
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync,renameSync,existsSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { expect,test } from 'vitest';
import { acquireEntityLock,ReplayDriver,NativeRuntimePlatform,type NativeEntityLease } from '@vane/agent-gateway';
import { RuntimeStore,RunnerRegistry,SessionManager,TaskService,WorkspaceService,WorkspaceDispatcher,ResourceCoordinator,type ManagedTask,type WorkspaceRecord,type WorkspaceOptions } from '../src/index.js';

const binary=resolve('target/debug/vane-mcp.exe');
async function fixture(checkpoint?:WorkspaceOptions['checkpoint']){
  const parent=resolve('target/issue-29/dispatch-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source');mkdirSync(source);
  const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',cwd,...args],{encoding:'utf8',windowsHide:true}).trim();
  git(source,'init','-b','main');git(source,'config','core.autocrlf','false');git(source,'config','user.email','fixture@example.invalid');git(source,'config','user.name','fixture');
  writeFileSync(join(source,'code'),'base');git(source,'add','.');git(source,'commit','-m','baseline');const sha=git(source,'rev-parse','HEAD');
  const store=new RuntimeStore(join(root,'runtime.db'));store.putProject({id:'p',name:'project',cwd:source});const registry=new RunnerRegistry(store);
  registry.create({id:'runner',name:'fixture',driverType:'codex_app_server',command:[process.execPath,'fixture'],maxConcurrency:2,contextPolicy:{contextWindowTokens:1000}});
  const sessions=new SessionManager(store,registry,()=>new ReplayDriver([])),tasks=new TaskService(store,sessions,'fixture-owner',async()=>({prompt:'fixture',evidence:{}}),()=>{});
  const resources=new ResourceCoordinator();
  const leases:{path:string;lease:NativeEntityLease}[]=[];
  const workspaces=new WorkspaceService(store,{locks:{acquire:async(path,signal)=>{const lease=await acquireEntityLock(binary,path,signal);leases.push({path,lease});return lease;}},runtime:new NativeRuntimePlatform(binary),
    authorizeSetup:async setup=>({platform:process.platform,implementationVersion:setup.implementationVersion,evidenceId:setup.evidenceId,controlledStart:true,ownership:true,physicalStop:true,approvalId:setup.approvalId,command:setup.command,args:setup.args}),
    acquireVerify:async(copy,signal)=>{const ownerToken=JSON.stringify(copy.payload.setup!.identity),permit=await resources.acquire({kind:'VerifySemaphore',key:'setup',ownerToken,deadline:Date.now()+30000,...(signal?{abort:signal}:{})});return {release:()=>{permit.release(ownerToken);}};},...(checkpoint?{checkpoint}:{})});
  let authorize:(_task:ManagedTask,_copy:WorkspaceRecord)=>Promise<{platform:NodeJS.Platform;implementationVersion:string;evidenceId:string;controlledStart:true;ownership:true;physicalStop:true;approvalId:string;command:string;args:string[]}>=async()=>({platform:process.platform,implementationVersion:'native-27dab329',evidenceId:'Windows-native',controlledStart:true as const,ownership:true as const,physicalStop:true as const,approvalId:'issue-29-test',command:process.execPath,args:['fixture']});
  const dispatcher=new WorkspaceDispatcher(store,workspaces,resources,(task,copy)=>authorize(task,copy));
  async function prepare(id:string){tasks.create({id,projectId:'p',runnerId:'runner',goal:'write',cwd:source,sourceCwd:source,workspaceMode:'worktree'});
    const copy=await workspaces.prepare({taskId:id,workspaceId:'w'+id,operationId:'op'+id,sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'.vane-wt')});
    tasks.bindWorkspace(id,copy,{workspaceId:copy.id,cwd:copy.cwd,baselineSha:sha,writeBoundary:copy.cwd});
    const current=tasks.require(id),identity={workspaceId:copy.id,ownerIncarnation:'dispatch-owner',runId:'run'+id,runEpoch:copy.ownerEpoch+1,expectedTurnId:'turn'+id,requirementRevision:1};
    const pending={...current,state:'queued' as const,dispatch:{phase:'pending' as const,dueAt:0,identity}};store.putTask(pending);return {task:pending,copy,identity};}
  return {root,source,sha,store,tasks,workspaces,resources,dispatcher,prepare,git,leases,setAuthorize(value:typeof authorize){authorize=value;},
    async close(){resources.close();await workspaces.close();await tasks.close();store.close();}};
}

test.skipIf(process.platform!=='win32')('C4/W02 reservation and finalize reject changed requirements and stale Run identities through real SQLite/native reservations',async()=>{
  const f=await fixture();try{
    const a=await f.prepare('a');f.setAuthorize(async(task)=>{f.store.putTask({...task,requirementRevision:2});return {platform:process.platform,implementationVersion:'native',evidenceId:'Windows',controlledStart:true,ownership:true,physicalStop:true,approvalId:'authorized',command:process.execPath,args:['fixture']};});
    await expect(f.dispatcher.begin(a.task,new AbortController().signal)).rejects.toThrow('STALE_TASK');expect(f.workspaces.get(a.copy.id)?.payload.execution).toBeUndefined();
    f.setAuthorize(async()=>({platform:process.platform,implementationVersion:'native',evidenceId:'Windows',controlledStart:true,ownership:true,physicalStop:true,approvalId:'authorized',command:process.execPath,args:['fixture']}));
    const b=await f.prepare('b');await f.dispatcher.begin(b.task,new AbortController().signal);const sending={...b.task,dispatch:{...b.task.dispatch!,phase:'sending' as const}};f.store.putTask(sending);
    await expect(f.dispatcher.finalize(sending)).rejects.toThrow('FINALIZE_BINDING');expect(f.workspaces.get(b.copy.id)?.payload.execution?.phase).toBe('reserved');
    f.store.putRun({id:b.identity.runId,taskId:b.task.id,runnerId:'runner',identity:b.identity,status:'starting',holdsSlot:true});await f.dispatcher.finalize(sending);
    expect(()=>f.store.putRun({id:b.identity.runId,taskId:b.task.id,runnerId:'runner',identity:{...b.identity,expectedTurnId:'late'},status:'starting',holdsSlot:true})).toThrow('run_binding_immutable');
    expect(f.dispatcher.runtimeRequest(sending)).toMatchObject({cwd:b.copy.cwd,purpose:'code_write',executionIdentity:b.identity});
    await f.dispatcher.finish(sending,true);expect(f.resources.snapshot()).toEqual([]);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W08 loss of the actual native reservation owner fences finalized dispatch and notifies the controlled stop path',async()=>{
  const f=await fixture();try{const a=await f.prepare('a');let lost=false;await f.dispatcher.begin(a.task,new AbortController().signal,()=>{lost=true;});
    const peer=f.leases.find(item=>item.path===a.copy.reservationPath)!.lease.ownerProcessId!;expect(peer).toBeGreaterThan(0);process.kill(peer);
    const end=Date.now()+5000;while(!lost){if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}
    const sending={...a.task,dispatch:{...a.task.dispatch!,phase:'sending' as const}};f.store.putTask(sending);f.store.putRun({id:a.identity.runId,taskId:a.task.id,runnerId:'runner',identity:a.identity,status:'starting',holdsSlot:true});
    await expect(f.dispatcher.finalize(sending)).rejects.toThrow('STALE_OWNER');expect(f.workspaces.get(a.copy.id)?.payload.execution?.phase).toBe('reserved');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W03 actual controlled Setup hooks use VerifySemaphore; canceled wait leaves the queue and natural completion releases after physical stop',async()=>{
  const f=await fixture();try{
    for(const id of ['a','b'])f.tasks.create({id,projectId:'p',runnerId:'runner',goal:'setup',cwd:f.source,sourceCwd:f.source});
    const prepare=(id:string,signal?:AbortSignal)=>f.workspaces.prepare({taskId:id,workspaceId:'setup'+id,operationId:'prepare'+id,sourceCwd:f.source,selectedCommit:f.sha,controlRoot:join(f.root,'.vane-wt'),
      setup:{command:process.execPath,args:['-e',"require('fs').writeFileSync('setup-ready','yes');const timer=setInterval(()=>{if(require('fs').existsSync('finish')){clearInterval(timer);process.exit(0);}},10)"],approvalId:'authorized',evidenceId:'Windows-native',implementationVersion:'27dab329',identity:{workspaceId:'setup'+id,ownerIncarnation:'setup-owner',runId:'setup-run'+id,runEpoch:1,expectedTurnId:'setup-turn'+id,requirementRevision:1}}},signal);
    const first=prepare('a'),abort=new AbortController();
    const end=Date.now()+5000;while(!existsSync(join(f.root,'.vane-wt','setupa','setup-ready'))){if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}
    const second=prepare('b',abort.signal).catch(error=>error);const waitingEnd=Date.now()+5000;
    while(!f.resources.snapshot().some(queue=>queue.kind==='VerifySemaphore'&&queue.waiting.length===1)){if(Date.now()>=waitingEnd)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}
    abort.abort();expect((await second as Error).message).toBe('RESOURCE_CANCELED');writeFileSync(join(f.root,'.vane-wt','setupa','finish'),'yes');
    const result=await first;expect(result.phase).toBe('ready');expect(result.payload.setupEvidence?.writerStopped).toBe(true);expect(f.resources.snapshot()).toEqual([]);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('T09/W08 unresolved dispatch after actual SQLite reopen refuses same-copy takeover while another copy continues',async()=>{
  const f=await fixture();try{
    const a=await f.prepare('a'),b=await f.prepare('b');await f.dispatcher.begin(a.task,new AbortController().signal);
    await f.dispatcher.finish(a.task,false).catch(()=>{});expect(f.workspaces.get(a.copy.id)?.phase).toBe('preserved');
    const reopened=new RuntimeStore(join(f.root,'runtime.db'));
    const recovery=new WorkspaceService(reopened,{locks:{acquire:(path,signal)=>acquireEntityLock(binary,path,signal)}});
    // The first service owns the native reservation. A replacement cannot even reconcile the entity.
    const abort=new AbortController(),attempt=recovery.validateExecution(a.task.workspace.confirmation!,abort.signal).catch(error=>error);abort.abort();
    expect(await attempt).toBeInstanceOf(Error);await recovery.close();reopened.close();
    await f.dispatcher.begin(b.task,new AbortController().signal);expect(f.workspaces.get(b.copy.id)?.payload.execution?.phase).toBe('reserved');await f.dispatcher.finish(b.task,true);
    expect(readFileSync(join(a.copy.cwd,'code'),'utf8')).toBe('base');writeFileSync(join(f.root,'restart-evidence.json'),JSON.stringify(f.workspaces.list(),null,2));
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W01/W08 external HEAD and directory replacement fence and preserve one copy without resetting changes',async()=>{
  const f=await fixture();try{
    const a=await f.prepare('a'),b=await f.prepare('b');writeFileSync(join(a.copy.cwd,'code'),'external');f.git(a.copy.cwd,'add','.');f.git(a.copy.cwd,'-c','user.email=fixture@example.invalid','-c','user.name=fixture','commit','-m','external');
    await expect(f.dispatcher.begin(a.task,new AbortController().signal)).rejects.toThrow('HEAD_CHANGED');expect(f.workspaces.get(a.copy.id)?.phase).toBe('preserved');expect(readFileSync(join(a.copy.cwd,'code'),'utf8')).toBe('external');
    const preserved=b.copy.cwd+'-preserved';renameSync(b.copy.cwd,preserved);mkdirSync(b.copy.cwd);writeFileSync(join(b.copy.cwd,'foreign'),'preserve');
    await expect(f.dispatcher.begin(b.task,new AbortController().signal)).rejects.toThrow('DIRECTORY_REPLACED');expect(readFileSync(join(b.copy.cwd,'foreign'),'utf8')).toBe('preserve');expect(readFileSync(join(preserved,'code'),'utf8')).toBe('base');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('C4 protected main Git/index drift is detected at finalize and never rewritten',async()=>{
  const f=await fixture();try{const a=await f.prepare('a');await f.dispatcher.begin(a.task,new AbortController().signal);
    const sending={...a.task,dispatch:{...a.task.dispatch!,phase:'sending' as const}};f.store.putTask(sending);f.store.putRun({id:a.identity.runId,taskId:a.task.id,runnerId:'runner',identity:a.identity,status:'starting',holdsSlot:true});
    writeFileSync(join(f.source,'code'),'external-main-change');f.git(f.source,'add','code');const index=readFileSync(join(f.source,'.git','index'));
    await expect(f.dispatcher.finalize(sending)).rejects.toThrow('PROTECTED_GIT_DRIFT');await expect(f.dispatcher.finish(sending,true)).rejects.toThrow('UNCONFIRMED');
    expect(f.workspaces.get(a.copy.id)?.phase).toBe('preserved');expect(readFileSync(join(f.source,'.git','index'))).toEqual(index);expect(f.resources.snapshot()).toEqual([]);
  }finally{await f.close();}
});
