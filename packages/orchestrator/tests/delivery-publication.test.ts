import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { acquireEntityLock } from '../../agent-gateway/src/runtime/entity-lock.js';
import { NativeRuntimePlatform } from '../../agent-gateway/src/runtime/platform.js';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { RunnerRegistry } from '../src/session/runner-registry.js';
import { ResourceCoordinator } from '../src/resources/coordinator.js';
import { WorkspaceService } from '../src/workspace/service.js';
import { WorkspaceDispatcher, protectedGitDigest } from '../src/workspace/dispatch.js';
import { DeliveryService } from '../src/workspace/delivery.js';
import { git, text } from '../src/workspace/delivery-git.js';
import type { ManagedTask } from '../src/tasks/task-service.js';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
async function fixture(){
  const parent=resolve('target/issue-29/publication-fixtures');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'case-')),source=join(root,'source');await mkdir(source);
  await git(source,['init','-b','main']);await git(source,['config','core.autocrlf','false']);
  await git(source,['config','user.name','fixture']);await git(source,['config','user.email','fixture@example.invalid']);
  await writeFile(join(source,'code'),'baseline');await git(source,['add','.']);await git(source,['commit','-m','baseline']);
  const sha=await text(source,['rev-parse','HEAD']),commonDir=await realpath(join(source,'.git'));
  const store=new RuntimeStore(join(root,'runtime.db'));store.putProject({id:'p',name:'p',cwd:source});
  new RunnerRegistry(store).create({id:'r',name:'r',driverType:'codex_app_server',command:[process.execPath,'fixture'],maxConcurrency:2,contextPolicy:{contextWindowTokens:1000}});
  for(const id of ['a','b'])store.putTask({id,projectId:'p',kind:'general',cwd:source});
  const binary=resolve(process.env.VANE_NATIVE_BINARY??`target/debug/vane-mcp${process.platform==='win32'?'.exe':''}`),held=new Map<string,number>();
  let attempted:(()=>void)|undefined;
  const workspaces=new WorkspaceService(store,{locks:{async acquire(path,signal){
    if(path===commonDir)attempted?.();
    const lease=await acquireEntityLock(binary,path,signal);held.set(path,(held.get(path)??0)+1);
    return {onLost:(listener:()=>void)=>lease.onLost(listener),async release(){await lease.release();held.set(path,held.get(path)!-1);}};
  }}});
  const request=(id:string)=>({taskId:id,workspaceId:id,operationId:`op-${id}`,sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'control')});
  const a=await workspaces.prepare(request('a')),resources=new ResourceCoordinator();
  // Synthetic trusted approval port and stopped input; no code writer is launched.
  // Git, SQLite, WorkspaceService and all reservation/common locks are native.
  const dispatcher=new WorkspaceDispatcher(store,workspaces,resources,async()=>({platform:process.platform,implementationVersion:'synthetic-test',evidenceId:'synthetic-approval',controlledStart:true,ownership:true,physicalStop:true,approvalId:'synthetic-approval',command:process.execPath,args:['fixture']}));
  const identity={workspaceId:'a',ownerIncarnation:'owner',runId:'run-a',runEpoch:a.ownerEpoch+1,expectedTurnId:'turn-a',requirementRevision:1};
  const pending:ManagedTask={id:'a',projectId:'p',kind:'general',cwd:a.cwd,runnerId:'r',goal:'write',state:'queued',acceptance:[],frozenPaths:[],repeatMetrics:{sameBasisRepeats:0,necessaryRechecks:0},
    workspace:{id:'a',mode:'worktree',sourceCwd:source,confirmation:{workspaceId:'a',cwd:a.cwd,baselineSha:sha,writeBoundary:a.cwd}},requirementRevision:1,trigger_meta_json:null,
    completionPolicy:'human_review',quotas:{turns:20,wallClockMs:300000,automaticContinuations:2},turns:0,elapsedMs:0,automaticContinuations:0,resource:{status:'idle'},handoff:{verified:[],claims:[],unresolved:[]},dispatch:{phase:'pending',dueAt:0,identity}};
  store.putTask(pending);await dispatcher.begin(pending,new AbortController().signal);
  const sending={...pending,dispatch:{...pending.dispatch!,phase:'sending' as const}};store.putTask(sending);
  store.putRun({id:identity.runId,taskId:'a',runnerId:'r',identity,status:'starting',holdsSlot:true});
  const delivery=new DeliveryService(store,workspaces,resources,{runtime:new NativeRuntimePlatform(binary),authorizeVerification:async()=>true});
  const snapshot=async()=>({index:await readFile(join(commonDir,'index')),config:await readFile(join(commonDir,'config')),code:await readFile(join(source,'code')),head:await text(source,['rev-parse','HEAD']),heads:await text(source,['rev-parse','refs/heads/main'])});
  const initial=await snapshot();
  return {root,source,sha,commonDir,store,workspaces,dispatcher,delivery,resources,sending,identity,held,
    prepareB:()=>workspaces.prepare(request('b')),onCommonAttempt(fn:()=>void){attempted=fn;},
    digest:()=>{const current=workspaces.get('a')!;return workspaces.withGitLock(current,()=>protectedGitDigest(current,[],false,store));},
    async finalize(){await dispatcher.finalize(sending);},
    async stop(){await dispatcher.finish(sending,true);store.putRun({id:identity.runId,taskId:'a',runnerId:'r',identity,status:'completed',holdsSlot:false});store.putTask({...sending,state:'active',dispatch:{...sending.dispatch,phase:'sent'},stopStatus:'confirmed',inReview:true});},
    freeze:()=>delivery.freeze({workspaceId:'a',artifactId:'artifact-a',identity,targetRef:'refs/heads/main',targetSha:sha}),
    async unchanged(){expect(await snapshot()).toEqual(initial);},
    async close(){await delivery.close();resources.close();await workspaces.close();store.close();},
  };
}


async function stoppedB(f:Awaited<ReturnType<typeof fixture>>){
  const b=await f.prepareB(),identity={...f.identity,workspaceId:'b',ownerIncarnation:'owner-b',runId:'run-b',runEpoch:b.ownerEpoch+1,expectedTurnId:'turn-b'};
  const pending:ManagedTask={...f.sending,id:'b',cwd:b.cwd,state:'queued',resource:{status:'idle'},
    workspace:{id:'b',mode:'worktree',sourceCwd:f.source,confirmation:{workspaceId:'b',cwd:b.cwd,baselineSha:f.sha,writeBoundary:b.cwd}},
    dispatch:{phase:'pending',dueAt:0,identity},handoff:{verified:[],claims:[],unresolved:[]}};
  f.store.putTask(pending);await f.dispatcher.begin(pending,new AbortController().signal);
  const sending={...pending,dispatch:{...pending.dispatch!,phase:'sending' as const}};f.store.putTask(sending);
  f.store.putRun({id:identity.runId,taskId:'b',runnerId:'r',identity,status:'starting',holdsSlot:true});
  await f.dispatcher.finalize(sending);await f.dispatcher.finish(sending,true);
  f.store.putRun({id:identity.runId,taskId:'b',runnerId:'r',identity,status:'completed',holdsSlot:false});
  f.store.putTask({...sending,state:'active',dispatch:{...sending.dispatch,phase:'sent'},stopStatus:'confirmed',inReview:true});
  return identity;
}

for(const stage of ['artifact','candidate','branch'] as const){
  test('S2 '+stage+' publishes a real sibling ref coherently with independent finalize (synthetic host approval/stop)',async()=>{
    const f=await fixture(),arrived=deferred<void>(),release=deferred<void>();
    let operation:Promise<unknown>|undefined,publication:Promise<unknown>|undefined;
    try{
      const identity=await stoppedB(f);
      const freeze=()=>f.delivery.freeze({workspaceId:'b',artifactId:'artifact-b',identity,targetRef:'refs/heads/main',targetSha:f.sha});
      let frozen:Awaited<ReturnType<typeof freeze>>|undefined;
      if(stage!=='artifact')frozen=await freeze();
      const saveTask=f.workspaces.saveDeliveryTask.bind(f.workspaces),save=f.workspaces.saveDelivery.bind(f.workspaces);
      let held=false;
      vi.spyOn(f.workspaces,'saveDeliveryTask').mockImplementation(async(...args)=>{
        const [record,delivery]=args;
        if(!held&&record.id==='b'&&((stage==='artifact'&&delivery.phase==='frozen')||(stage==='branch'&&delivery.phase==='verified'))){held=true;arrived.resolve();await release.promise;}
        return saveTask(...args);
      });
      vi.spyOn(f.workspaces,'saveDelivery').mockImplementation(async(...args)=>{
        const [record,delivery]=args;
        if(!held&&stage==='candidate'&&record.id==='b'&&delivery.candidate&&!record.payload.delivery?.candidate){held=true;arrived.resolve();await release.promise;}
        return save(...args);
      });
      publication=stage==='artifact'?freeze():f.delivery.verify({workspaceId:'b',identity,manifestSha256:frozen!.manifestSha256!,
        command:process.execPath,args:['-e','process.exit(0)']});
      void publication.catch(()=>{});await arrived.promise;
      const ref=stage==='artifact'?'refs/vane/artifacts/artifact-b':stage==='candidate'?'refs/vane/candidates/artifact-b':'refs/heads/vane/b-artifact-b';
      const actualSha=await text(f.source,['rev-parse',ref]),ledgerBefore=f.workspaces.get('b')!,coordinated=(f.held.get(f.commonDir)??0)>0;
      const attempted=deferred<void>();f.onCommonAttempt(()=>attempted.resolve());operation=f.finalize();void operation.catch(()=>{});await attempted.promise;
      let capturedError:string|undefined;
      if(!coordinated)try{await operation;}catch(error){capturedError=error instanceof Error?error.message:String(error);}
      await writeFile(join(f.root,'publication-schedule.json'),JSON.stringify({stage,ref,actualSha,coordinated,capturedError,
        ledgerBeforePublication:ledgerBefore,sourceScope:'Real Git refs/native locks/Workspace/SQLite; host approval and writer-stop inputs synthetic'},null,2));
      release.resolve();await expect(operation).resolves.toBeUndefined();
      const result=await publication;expect(result).toHaveProperty('phase',stage==='artifact'?'frozen':'verified');
      await f.unchanged();expect(f.workspaces.get('a')?.payload.execution?.phase).toBe('finalized');
      await f.dispatcher.finish(f.sending,true);
    }finally{release.resolve();await Promise.allSettled([operation,publication].filter(x=>x!==undefined));vi.restoreAllMocks();await f.close();}
  });
}


test('S2 candidate registration releases the Git lock before waiting for verification admission',async()=>{
  const f=await fixture(),waiting=deferred<void>();
  let verification:Promise<unknown>|undefined,blocker:Awaited<ReturnType<ResourceCoordinator['acquire']>>|undefined;
  const ownerToken='held-verification-slot';
  try{
    const identity=await stoppedB(f);
    const artifact=await f.delivery.freeze({workspaceId:'b',artifactId:'artifact-b',identity,targetRef:'refs/heads/main',targetSha:f.sha});
    blocker=await f.resources.acquire({kind:'VerifySemaphore',key:'delivery',ownerToken,deadline:Date.now()+60000});
    const acquire=f.resources.acquire.bind(f.resources);
    vi.spyOn(f.resources,'acquire').mockImplementation(request=>{
      if(request.kind==='VerifySemaphore'&&request.ownerToken!==ownerToken)waiting.resolve();
      return acquire(request);
    });
    verification=f.delivery.verify({workspaceId:'b',identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});
    void verification.catch(()=>{});await waiting.promise;
    const registered=f.workspaces.get('b')!.payload.delivery!;
    expect(registered.phase).toBe('verifying');expect(registered.candidate!.evidence.writerStopped).toBe(false);
    expect(await text(f.source,['rev-parse','refs/vane/candidates/artifact-b'])).toBe(registered.candidate!.commitSha);
    expect(f.held.get(f.commonDir)??0).toBe(0);
    await expect(f.finalize()).resolves.toBeUndefined();await f.unchanged();
    expect(blocker.release(ownerToken)).toBe(true);blocker=undefined;
    await expect(verification).resolves.toHaveProperty('phase','verified');
    await f.dispatcher.finish(f.sending,true);
  }finally{blocker?.release(ownerToken);await Promise.allSettled(verification?[verification]:[]);vi.restoreAllMocks();await f.close();}
});
