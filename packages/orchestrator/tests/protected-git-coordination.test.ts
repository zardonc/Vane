import { mkdir, mkdtemp, readFile, realpath, writeFile, unlink, link } from 'node:fs/promises';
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

// Only scheduling is intercepted: the subprocess and its captured stdout are real.
const capture=vi.hoisted(()=>({next:undefined as undefined|((stdout:string)=>Promise<void>)}));
vi.mock('node:child_process',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:child_process')>();
  const {promisify}=await import('node:util'),execute=promisify(actual.execFile);
  return {...actual,execFile:Object.assign((...args:Parameters<typeof actual.execFile>)=>actual.execFile(...args),{
    [promisify.custom]:async(...args:Parameters<typeof execute>)=>{
      const result=await execute(...args);
      if((args[1] as readonly string[]).includes('for-each-ref')&&capture.next){
        const hold=capture.next;capture.next=undefined;await hold(result.stdout as string);
      }
      return result;
    },
  })};
});

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
async function fixture(){
  const parent=resolve('target/s1-r-repair/fixtures');await mkdir(parent,{recursive:true});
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
  const delivery=new DeliveryService(store,workspaces,resources,{runtime:new NativeRuntimePlatform(binary),authorizeVerification:async()=>false});
  const snapshot=async()=>({index:await readFile(join(commonDir,'index')),config:await readFile(join(commonDir,'config')),code:await readFile(join(source,'code')),head:await text(source,['rev-parse','HEAD']),heads:await text(source,['for-each-ref','refs/heads'])});
  const initial=await snapshot();
  return {root,source,sha,commonDir,store,workspaces,dispatcher,delivery,sending,identity,held,
    prepareB:()=>workspaces.prepare(request('b')),onCommonAttempt(fn:()=>void){attempted=fn;},
    digest:()=>{const current=workspaces.get('a')!;return workspaces.withGitLock(current,()=>protectedGitDigest(current,[],false,store));},
    async finalize(){await dispatcher.finalize(sending);},
    async stop(){await dispatcher.finish(sending,true);store.putRun({id:identity.runId,taskId:'a',runnerId:'r',identity,status:'completed',holdsSlot:false});store.putTask({...sending,state:'active',dispatch:{...sending.dispatch,phase:'sent'},stopStatus:'confirmed',inReview:true});},
    freeze:()=>delivery.freeze({workspaceId:'a',artifactId:'artifact-a',identity,targetRef:'refs/heads/main',targetSha:sha}),
    async unchanged(){expect(await snapshot()).toEqual(initial);},
    async close(){capture.next=undefined;await delivery.close();resources.close();await workspaces.close();store.close();},
  };
}

for(const stage of ['finalize','finish','freeze'] as const){
  test(`S1-R ${stage} captures real refs coherently with a concurrent native sibling preparation (synthetic approval/stop)`,async()=>{
    const f=await fixture(),captured=deferred<string>(),release=deferred<void>();
    let operation:Promise<unknown>|undefined,b:ReturnType<typeof f.prepareB>|undefined;
    try{
      if(stage!=='finalize')await f.finalize();if(stage==='freeze')await f.stop();
      capture.next=async stdout=>{captured.resolve(stdout);await release.promise;};
      operation=stage==='finalize'?f.finalize():stage==='finish'?f.dispatcher.finish(f.sending,true):f.freeze();
      // Observe rejection immediately without changing the original promise verdict.
      void operation.catch(()=>{});
      const stdout=await captured.promise;expect(stdout).not.toContain('refs/vane/baselines/op-b:');expect(stdout).not.toContain('refs/vane/runs/b:');
      const coordinated=(f.held.get(f.commonDir)??0)>0,attempt=deferred<void>();f.onCommonAttempt(()=>attempt.resolve());
      b=f.prepareB();void b.catch(()=>{});await attempt.promise;
      if(coordinated){expect(f.workspaces.get('b')?.phase).toBe('occupied');expect(await text(f.source,['for-each-ref','refs/vane/runs/b'])).toBe('');}
      else{
        // On unchanged production source this completes B, then feeds A the old real output.
        expect((await b).phase).toBe('ready');
        expect(await text(f.source,['rev-parse','refs/vane/baselines/op-b'])).toBe(f.sha);
        expect(await text(f.source,['rev-parse','refs/vane/runs/b'])).toBe(f.sha);
      }
      await writeFile(join(f.root,'schedule.json'),JSON.stringify({stage,coordinated,capturedRefs:stdout,ledgerAtRelease:f.store.listWorkspaces()},null,2));
      release.resolve();if(stage==='freeze')await expect(operation).resolves.toHaveProperty('phase','frozen');else await expect(operation).resolves.toBeUndefined();
      expect((await b).phase).toBe('ready');await f.unchanged();
      if(stage==='finalize'){expect(f.workspaces.get('a')?.payload.execution?.phase).toBe('finalized');await f.dispatcher.finish(f.sending,true);}
      else if(stage==='finish')expect(f.workspaces.get('a')?.payload.execution?.phase).toBe('idle');
      else expect(f.delivery.get('a')?.phase).toBe('frozen');
    }finally{release.resolve();await Promise.allSettled([operation,b].filter(value=>value!==undefined));await f.close();}
  });
}

test('S1-R coordinated production finalize rejects stable wrong, malformed, missing, symbolic and hardlinked sibling pins',async()=>{
  const f=await fixture();try{
    const b=await f.prepareB(),before=await f.digest(),alternate=await text(f.source,['commit-tree',await text(f.source,['rev-parse','HEAD^{tree}']),'-p',f.sha,'-m','alternate']);
    for(const ref of [`refs/vane/baselines/${b.lastOpId}`,`refs/vane/runs/${b.id}`]){
      const path=join(f.commonDir,ref),bytes=await readFile(path);
      await git(f.source,['update-ref','--no-deref',ref,alternate]);await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await writeFile(path,bytes);
      await writeFile(path,'malformed\n');await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await writeFile(path,bytes);
      await unlink(path);await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await writeFile(path,bytes);
      await git(f.source,['symbolic-ref',ref,'refs/heads/main']);await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await writeFile(path,bytes);
      const linked=join(f.root,ref.split('/').at(-2)!);await writeFile(linked,bytes);await unlink(path);await link(linked,path);
      await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await unlink(path);await writeFile(path,bytes);
      expect(await f.digest()).toBe(before);
    }
    const malformed={...b,payload:{...b.payload,selectedCommit:alternate}};expect(f.store.casWorkspace(b,malformed)).toBe(true);
    await expect(f.finalize()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_IDENTITY');expect(f.store.casWorkspace(malformed,b)).toBe(true);
    await f.finalize();await f.dispatcher.finish(f.sending,true);await f.unchanged();
  }finally{await f.close();}
});

test('S1-R coordinated production finalize still protects own/user/unknown refs and main bytes, index and config',async()=>{
  const f=await fixture();try{
    await f.prepareB();const alternate=await text(f.source,['commit-tree',await text(f.source,['rev-parse','HEAD^{tree}']),'-p',f.sha,'-m','alternate']);
    for(const ref of ['refs/vane/baselines/op-a','refs/vane/runs/a','refs/heads/main','refs/heads/user','refs/vane/runs/unknown','refs/vane/baselines/unknown']){
      const existing=await text(f.source,['for-each-ref',ref]);await git(f.source,['update-ref','--no-deref',ref,alternate]);
      await expect(f.finalize()).rejects.toThrow('WORKSPACE_PROTECTED_GIT_DRIFT');
      await git(f.source,existing?['update-ref','--no-deref',ref,f.sha]:['update-ref','--no-deref','-d',ref]);
    }
    for(const path of [join(f.source,'code'),join(f.commonDir,'config')]){
      const bytes=await readFile(path);await writeFile(path,path.endsWith('config')?Buffer.concat([bytes,Buffer.from('\n[vane]\n unapproved = changed\n')]):'changed');
      await expect(f.finalize()).rejects.toThrow('WORKSPACE_PROTECTED_GIT_DRIFT');await writeFile(path,bytes);
    }
    const index=join(f.commonDir,'index'),bytes=await readFile(index),blob=await text(f.source,['hash-object','-w','--stdin'],Buffer.from('changed index'));
    await git(f.source,['update-index','--cacheinfo','100644',blob,'code']);await expect(f.finalize()).rejects.toThrow('WORKSPACE_PROTECTED_GIT_DRIFT');await writeFile(index,bytes);
    await f.finalize();await f.dispatcher.finish(f.sending,true);await f.unchanged();
  }finally{await f.close();}
});

test('S1-R coordinated capture retains real frozen sibling delivery identity and immutable artifact ref checks',async()=>{
  const f=await fixture();try{
    await f.finalize();await f.stop();const artifact=await f.freeze(),b=await f.prepareB(),a=f.workspaces.get('a')!;
    const digest=()=>f.workspaces.withGitLock(b,()=>protectedGitDigest(b,[],true,f.store)),before=await digest();
    for(const manifest of [{...artifact.manifest!,workspaceId:'unknown'},{...artifact.manifest!,taskId:'unknown'},
      {...artifact.manifest!,identity:{...artifact.identity,expectedTurnId:'unknown'}}]){
      const malformed={...a,payload:{...a.payload,delivery:{...artifact,manifest}}};expect(f.store.casWorkspace(a,malformed)).toBe(true);
      await expect(digest()).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_IDENTITY');expect(f.store.casWorkspace(malformed,a)).toBe(true);
    }
    const ref='refs/vane/artifacts/artifact-a',sha=artifact.manifest!.resultSha;
    const alternate=await text(f.source,['commit-tree',artifact.manifest!.resultTree,'-p',sha,'-m','alternate']);
    await git(f.source,['update-ref','--no-deref',ref,alternate]);await expect(digest()).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');await git(f.source,['update-ref','--no-deref',ref,sha]);
    await git(f.source,['update-ref','--no-deref','-d',ref]);await expect(digest()).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');await git(f.source,['update-ref','--no-deref',ref,sha]);
    expect(await digest()).toBe(before);await f.unchanged();
  }finally{await f.close();}
});
