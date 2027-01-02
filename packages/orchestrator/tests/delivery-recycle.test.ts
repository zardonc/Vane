import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ExecutionIdentity, RuntimeEvidence, RuntimePlatformPort } from '@vane/agent-gateway';
import { ResourceCoordinator } from '../src/resources/coordinator.js';
import type { RuntimeStore } from '../src/store/runtime-store.js';
import type { ManagedTask } from '../src/tasks/task-service.js';
import { DeliveryService, requirementsDigest } from '../src/workspace/delivery.js';
import { diskDigest, git, hash, text } from '../src/workspace/delivery-git.js';
import type { ArtifactManifest, DeliveryRecord } from '../src/workspace/delivery-types.js';
import { protectedGitDigest } from '../src/workspace/dispatch.js';
import type { WorkspaceService } from '../src/workspace/service.js';
import type { WorkspaceRecord } from '../src/workspace/types.js';

// Observe actual removal attempts while retaining the real Git and filesystem checks.
vi.mock('../src/workspace/delivery-git.js', async importOriginal => {
  const actual=await importOriginal<typeof import('../src/workspace/delivery-git.js')>();
  return {...actual,git:vi.fn(actual.git)};
});

async function fixture(mutate?:(point:'checkpoint'|'lock-wait')=>Promise<void>){
  const parent=resolve('target/pr34-ns-repair/recycle-fixtures');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'case-')),source=join(root,'source'),controlRoot=join(root,'control');
  const directory=join(controlRoot,'.meta','artifacts','empty'),cwd=join(controlRoot,'workspace'),candidateCwd=join(directory,'candidate');
  await mkdir(source);await mkdir(directory,{recursive:true});
  await git(source,['init','-b','main']);await git(source,['commit','--allow-empty','-m','empty baseline']);
  const sha=await text(source,['rev-parse','HEAD']),tree=await text(source,['rev-parse','HEAD^{tree}']);
  await git(source,['worktree','add','--detach',cwd,sha]);await git(source,['worktree','add','--detach',candidateCwd,sha]);
  await git(source,['update-ref','refs/vane/artifacts/empty',sha]);
  await git(source,['update-ref','refs/vane/candidates/empty',sha]);
  const identity:ExecutionIdentity={workspaceId:'w',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
  const verifyIdentity={...identity,runId:'verify-op',expectedTurnId:'verify-empty'};
  const runtimePath=join(controlRoot,'.meta','runtime','verify-op.json');await mkdir(join(controlRoot,'.meta','runtime'));
  await writeFile(runtimePath,JSON.stringify({operationId:verifyIdentity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:verifyIdentity}));
  const evidence:RuntimeEvidence={type:'stopped',writerStopped:true,takeoverAllowed:false};let stopped=true;
  const reconcile=vi.fn(async()=>({...evidence,writerStopped:stopped}));
  const runtime:RuntimePlatformPort={reconcile,capabilities:async()=>evidence,start:async()=>{throw new Error('pure fixture never starts a native runtime');}};
  const task:ManagedTask={id:'t',projectId:'p',kind:'general',state:'active',runnerId:'r',goal:'empty delivery',acceptance:['empty tree is valid'],requirementRevision:1,deliveryContract:'baseline_patch',cwd,
    frozenPaths:[],repeatMetrics:{sameBasisRepeats:0,necessaryRechecks:0},trigger_meta_json:null,completionPolicy:'human_review',
    quotas:{turns:1,wallClockMs:1000,automaticContinuations:0},turns:1,automaticContinuations:0,elapsedMs:0,
    resource:{status:'idle'},stopStatus:'confirmed',handoff:{verified:[],claims:[],unresolved:[]},
    workspace:{id:'w',mode:'worktree',sourceCwd:source,confirmation:{workspaceId:'w',cwd,baselineSha:sha,writeBoundary:cwd}},
    dispatch:{phase:'sent',dueAt:0,identity}};
  let record:WorkspaceRecord={id:'w',taskId:'t',mode:'worktree',ownership:'managed',sourceCwd:source,cwd,controlRoot,
    rootIdentity:'fake-port-root',repoKey:source,commonDir:await realpath(join(source,'.git')),baseHeadSha:sha,baselineSha:sha,expectedHeadSha:sha,
    lastOpId:'op',phase:'cleanup_pending',ownerEpoch:1,ownerIncarnation:'owner',reservationPath:cwd,setupStatus:'not_required',payload:{selectedCommit:sha}};
  const manifest:ArtifactManifest={schema:1,artifactId:'empty',workspaceId:'w',taskId:'t',identity,baselineSha:sha,resultTree:tree,resultSha:sha,
    targetRef:'refs/heads/main',targetSha:sha,requirementRevision:1,requirementsDigest:requirementsDigest(task),contract:'baseline_patch',files:[],
    patchSha256:hash(''),diskDigest:await diskDigest(cwd),createdAt:0};
  const manifestBytes=JSON.stringify(manifest);await writeFile(join(directory,'manifest.json'),manifestBytes);await writeFile(join(directory,'baseline.patch'),'');
  const artifactModes=await Promise.all(['manifest.json','baseline.patch'].map(async name=>(await lstat(join(directory,name))).mode));
  const physical=await lstat(candidateCwd,{bigint:true});
  const delivery:DeliveryRecord={artifactId:'empty',operationId:'op',phase:'cleanup_pending',directory,identity,manifest,manifestSha256:hash(manifestBytes),
    candidate:{targetSha:sha,treeSha:tree,commitSha:sha,cwd:candidateCwd,command:'fake-verifier',args:[],exitCode:0,evidence,
      diskDigest:await diskDigest(candidateCwd),directoryIdentity:`${physical.dev}:${physical.ino}:${physical.birthtimeNs}`},
    protectedDigest:await protectedGitDigest(record,['refs/vane/artifacts/empty','refs/vane/candidates/empty'])};
  record={...record,payload:{...record.payload,delivery}};
  const store={getTask:()=>task,getRun:()=>({taskId:'t',identity}),listWorkspaces:()=>[record]} as unknown as RuntimeStore;
  let recycleGate=false,lockDepth=0;
  const coordinate=async(action:()=>Promise<unknown>)=>{
    expect(lockDepth).toBe(0);lockDepth++;
    try{return await action();}finally{lockDepth--;}
  };
  const captureLocks=vi.fn(async(_record:WorkspaceRecord,action:()=>Promise<unknown>)=>coordinate(action));
  const released=vi.fn(),assertStopped=vi.fn(async()=>{}),recycleLocks=vi.fn(async(_record:WorkspaceRecord,action:()=>Promise<unknown>)=>{
    await mutate?.('lock-wait');return coordinate(action);
  });
  // Fake ownership/locking ports: keep fault injection at the destructive gate,
  // after the new coordinated read capture, and reject any nested acquisition.
  const withGitLock=(record:WorkspaceRecord,action:()=>Promise<unknown>)=>(recycleGate?recycleLocks:captureLocks)(record,action);
  const workspaces={get:()=>record,list:()=>[record],refreshStopped:assertStopped,assertStopped,withGitLock,
    saveDelivery:async(_record:WorkspaceRecord,next:DeliveryRecord,phase:WorkspaceRecord['phase'])=>(record={...record,phase,payload:{...record.payload,delivery:next}}),
    releaseRemoved:released} as unknown as WorkspaceService;
  const resources=new ResourceCoordinator(),service=new DeliveryService(store,workspaces,resources,{runtime,
    checkpoint:async phase=>{if(phase==='before_recycle'){recycleGate=true;await mutate?.('checkpoint');}}});
  const request={workspaceId:'w',identity,manifestSha256:delivery.manifestSha256!,authorization:'recycle_verified_workspace' as const};
  vi.mocked(git).mockClear();
  return {source,cwd,candidateCwd,directory,runtimePath,delivery,service,request,reconcile,released,recycleLocks,captureLocks,
    setStopped(value:boolean){stopped=value;},record:()=>record,
    async assertFrozen(){
      expect(hash(await readFile(join(directory,'manifest.json')))).toBe(delivery.manifestSha256);
      expect(hash(await readFile(join(directory,'baseline.patch')))).toBe(manifest.patchSha256);
      expect(await Promise.all(['manifest.json','baseline.patch'].map(async name=>(await lstat(join(directory,name))).mode))).toEqual(artifactModes);
    },
    removals:()=>vi.mocked(git).mock.calls.filter(([,args])=>args[0]==='worktree'&&args[1]==='remove'),
    async close(){await service.close();resources.close();}};
}

test('W11 same-identity empty candidate with rebound stopped proof can be recycled',async()=>{
  const f=await fixture();try{
    expect(await readdir(f.candidateCwd)).toEqual(['.git']);
    expect((await f.service.recycle(f.request)).phase).toBe('removed');
    expect(f.removals().map(([,args])=>args)).toEqual([
      ['worktree','remove','--force',f.candidateCwd],['worktree','remove','--force',f.cwd],
    ]);
    expect(f.reconcile).toHaveBeenCalledTimes(2);expect(f.released).toHaveBeenCalledOnce();
    expect(f.captureLocks).toHaveBeenCalledOnce();expect(f.recycleLocks).toHaveBeenCalledOnce();
    await expect(lstat(f.candidateCwd)).rejects.toMatchObject({code:'ENOENT'});await expect(lstat(f.cwd)).rejects.toMatchObject({code:'ENOENT'});
    await f.assertFrozen();
  }finally{await f.close();}
});

test.each(['checkpoint','lock-wait'] as const)('W11 empty candidate root replaced at %s preserves both roots without any force removal',async point=>{
  let preserved='';let replacementDigest='';
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(async current=>{if(current!==point)return;
    preserved=f.candidateCwd+'-preserved';const marker=await readFile(join(f.candidateCwd,'.git'));
    await rename(f.candidateCwd,preserved);await mkdir(f.candidateCwd);await writeFile(join(f.candidateCwd,'.git'),marker);
    replacementDigest=await diskDigest(f.candidateCwd);
  });
  try{
    await expect(f.service.recycle(f.request)).rejects.toThrow('DELIVERY_CANDIDATE_PRESERVED');
    expect(replacementDigest).toBe(f.delivery.candidate!.diskDigest);
    expect(f.recycleLocks).toHaveBeenCalledOnce();expect(f.removals()).toEqual([]);expect(f.released).not.toHaveBeenCalled();
    expect(await readdir(f.candidateCwd)).toEqual(['.git']);expect(await readdir(preserved)).toEqual(['.git']);
    expect(await readFile(join(f.candidateCwd,'.git'))).toEqual(await readFile(join(preserved,'.git')));
    expect((await lstat(f.cwd)).isDirectory()).toBe(true);expect(f.record().phase).toBe('cleanup_pending');
    await f.assertFrozen();
  }finally{await f.close();}
});

test.each(['backlink','HEAD','unknown-stop','runtime-identity'] as const)('W11 %s changed after initial candidate check preserves the candidate and source workspace',async scenario=>{
  let changedPath='';let changedBytes:Buffer|undefined;
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(async point=>{if(point!=='checkpoint')return;
    if(scenario==='backlink'){
      const gitDir=resolve(f.candidateCwd,await text(f.candidateCwd,['rev-parse','--git-dir']));
      changedPath=join(gitDir,'gitdir');changedBytes=Buffer.from(join(f.cwd,'.git')+'\n');await writeFile(changedPath,changedBytes);
    }else if(scenario==='HEAD'){
      const alternate=await text(f.source,['commit-tree',f.delivery.candidate!.treeSha,'-p',f.delivery.candidate!.commitSha],Buffer.from('external HEAD\n'));
      await git(f.candidateCwd,['update-ref','--no-deref','HEAD',alternate]);
      changedPath=resolve(f.candidateCwd,await text(f.candidateCwd,['rev-parse','--git-path','HEAD']));changedBytes=await readFile(changedPath);
    }else if(scenario==='unknown-stop')f.setStopped(false);
    else{changedPath=f.runtimePath;changedBytes=Buffer.from(JSON.stringify({...(JSON.parse(await readFile(changedPath,'utf8')) as object),ownerIncarnation:'foreign'}));await writeFile(changedPath,changedBytes);}
  });
  try{
    await expect(f.service.recycle(f.request)).rejects.toThrow(scenario==='backlink'||scenario==='HEAD'?'DELIVERY_CANDIDATE_PRESERVED':'WORKSPACE_PHYSICAL_STOP_REQUIRED');
    expect(f.removals()).toEqual([]);expect(f.released).not.toHaveBeenCalled();expect(f.recycleLocks).toHaveBeenCalledOnce();
    expect((await lstat(f.cwd)).isDirectory()).toBe(true);expect((await lstat(f.candidateCwd)).isDirectory()).toBe(true);
    expect(await diskDigest(f.candidateCwd)).toBe(f.delivery.candidate!.diskDigest);
    if(changedBytes)expect(await readFile(changedPath)).toEqual(changedBytes);
    if(scenario==='unknown-stop')expect(f.reconcile).toHaveBeenCalledTimes(2);
    expect(f.record().phase).toBe('cleanup_pending');
    await f.assertFrozen();
  }finally{await f.close();}
});

test('W11 candidate replaced with a directory link at the final checkpoint is preserved',async()=>{
  let preserved='';
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(async point=>{if(point!=='checkpoint')return;
    preserved=f.candidateCwd+'-preserved';await rename(f.candidateCwd,preserved);
    await symlink(preserved,f.candidateCwd,process.platform==='win32'?'junction':'dir');
  });
  try{
    await expect(f.service.recycle(f.request)).rejects.toThrow('DELIVERY_LINK_UNVERIFIED');
    expect(f.removals()).toEqual([]);expect((await lstat(f.candidateCwd)).isSymbolicLink()).toBe(true);
    expect(await readdir(preserved)).toEqual(['.git']);expect((await lstat(f.cwd)).isDirectory()).toBe(true);
    await f.assertFrozen();
  }finally{await f.close();}
});

test('W11 candidate root rebound while final stopped proof is awaited is preserved',async()=>{
  let preserved='';
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(async point=>{if(point!=='checkpoint')return;
    f.reconcile.mockImplementationOnce(async()=>{
      preserved=f.candidateCwd+'-preserved';const marker=await readFile(join(f.candidateCwd,'.git'));
      await rename(f.candidateCwd,preserved);await mkdir(f.candidateCwd);await writeFile(join(f.candidateCwd,'.git'),marker);
      return {type:'stopped',writerStopped:true,takeoverAllowed:false};
    });
  });
  try{
    await expect(f.service.recycle(f.request)).rejects.toThrow('DELIVERY_CANDIDATE_PRESERVED');
    expect(f.reconcile).toHaveBeenCalledTimes(2);expect(f.removals()).toEqual([]);
    expect(await readdir(f.candidateCwd)).toEqual(['.git']);expect(await readdir(preserved)).toEqual(['.git']);
    expect((await lstat(f.cwd)).isDirectory()).toBe(true);
    await f.assertFrozen();
  }finally{await f.close();}
});

test.each(['backlink','HEAD'] as const)('W11 candidate %s changed while final stopped proof is awaited is preserved',async scenario=>{
  const f:Awaited<ReturnType<typeof fixture>>=await fixture(async point=>{if(point!=='checkpoint')return;
    f.reconcile.mockImplementationOnce(async()=>{
      if(scenario==='backlink'){
        const gitDir=resolve(f.candidateCwd,await text(f.candidateCwd,['rev-parse','--git-dir']));
        await writeFile(join(gitDir,'gitdir'),join(f.cwd,'.git')+'\n');
      }else{
        const alternate=await text(f.source,['commit-tree',f.delivery.candidate!.treeSha,'-p',f.delivery.candidate!.commitSha],Buffer.from('external HEAD during stop proof\n'));
        await git(f.candidateCwd,['update-ref','--no-deref','HEAD',alternate]);
      }
      return {type:'stopped',writerStopped:true,takeoverAllowed:false};
    });
  });
  try{
    await expect(f.service.recycle(f.request)).rejects.toThrow('DELIVERY_CANDIDATE_PRESERVED');
    expect(f.reconcile).toHaveBeenCalledTimes(2);expect(f.removals()).toEqual([]);
    expect((await lstat(f.candidateCwd)).isDirectory()).toBe(true);expect((await lstat(f.cwd)).isDirectory()).toBe(true);
    await f.assertFrozen();
  }finally{await f.close();}
});
