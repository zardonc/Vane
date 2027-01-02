import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { RuntimePlatformPort } from '@vane/agent-gateway';
import { DeliveryService, ResourceCoordinator, RuntimeStore, WorkspaceService, type ManagedTask } from '../src/index.js';
import { fixture } from './delivery-fixture.js';

// Only the OS ownership port is fake: no native child, command execution, daemon or CIM provider.
const stopped={type:'stopped',writerStopped:true,takeoverAllowed:false,exitCode:0} as const;
const runtime:RuntimePlatformPort={capabilities:async()=>stopped,reconcile:async()=>stopped,start:async request=>{
  mkdirSync(dirname(request.recordPath),{recursive:true});writeFileSync(request.recordPath,JSON.stringify(request));
  return {request,starting:{...stopped,writerStopped:false},current:stopped,fence:()=>{},release:async()=>stopped,
    inspect:async()=>stopped,trackService:async()=>stopped,stop:async()=>stopped,close:async()=>{}};
}};
const locks={acquire:async()=>({release:async()=>{},onLost:()=>{}})};

async function verifiedFixture(){
  const f=await fixture({contract:'baseline_patch',runtime,locks});await f.stop();
  const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'approval',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.targetSha});
  await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:[]});
  return {...f,request:{workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'human-request',note:'Accept frozen patch'},
    sidecar:join(f.copy.controlRoot,'.meta','workspaces','w.json')};
}

test('interrupted sidecar-before-approval-CAS is reconciled to verified ledger without inventing approval',async()=>{
  const f=await verifiedFixture();try{
    const before=f.workspaces.get('w')!;let ahead:unknown;
    const fault=vi.spyOn(f.store,'casWorkspaceTask').mockImplementation((record,next)=>{ahead=next;throw new Error('CRASH_BEFORE_APPROVAL_COMMIT');});
    await expect(f.delivery.approve(f.request)).rejects.toThrow('CRASH_BEFORE_APPROVAL_COMMIT');fault.mockRestore();
    // Retain the exact sidecar bytes proposed by the interrupted real approval, including on older publication order.
    writeFileSync(f.sidecar,JSON.stringify(ahead));expect(f.workspaces.get('w')).toEqual(before);expect(f.store.getAttentionItem('delivery-approval:human-request')).toBeUndefined();
    await f.workspaces.reconcile('w');expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(before);
    expect(f.tasks.require('t').state).not.toBe('done');expect(f.store.getAttentionItem('delivery-approval:human-request')).toBeUndefined();
    expect((await f.delivery.approve(f.request)).phase).toBe('approved');
  }finally{await f.close();rmSync(f.root,{recursive:true,force:true});}
});

test('approval ledger commit before sidecar publication recovers its exact saved result and Task once',async()=>{
  const f=await verifiedFixture();try{
    const before=JSON.parse(readFileSync(f.sidecar,'utf8')),real=f.store.casWorkspaceTask.bind(f.store);
    const fault=vi.spyOn(f.store,'casWorkspaceTask').mockImplementation((...args)=>{const committed=real(...args);expect(committed).toBe(true);throw new Error('CRASH_AFTER_APPROVAL_COMMIT');});
    await expect(f.delivery.approve(f.request)).rejects.toThrow('CRASH_AFTER_APPROVAL_COMMIT');fault.mockRestore();
    expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(before);expect(f.workspaces.get('w')!.payload.delivery!.phase).toBe('approved');
    const result=await f.delivery.approve(f.request);expect(result.phase).toBe('approved');expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(f.workspaces.get('w'));
    expect(f.tasks.require('t').handoff.verified.filter(item=>item&&typeof item==='object'&&'kind' in item&&item.kind==='artifact_delivery_approval')).toHaveLength(1);
    expect(f.store.getAttentionItem('delivery-approval:human-request')!.data.result).toEqual(result);
  }finally{await f.close();rmSync(f.root,{recursive:true,force:true});}
});

test('approval publication recovery fences unknown stop, sidecar identity drift and changed pins',async()=>{
  const f=await verifiedFixture();try{
    const before=f.workspaces.get('w')!;let ahead:typeof before|undefined;
    const fault=vi.spyOn(f.store,'casWorkspaceTask').mockImplementation((_record,next)=>{ahead=next;throw new Error('CRASH_BEFORE_APPROVAL_COMMIT');});
    await expect(f.delivery.approve(f.request)).rejects.toThrow('CRASH_BEFORE_APPROVAL_COMMIT');fault.mockRestore();
    for(const changed of [{...ahead!,ownerIncarnation:'foreign-owner'},
      {...ahead!,payload:{...ahead!.payload,execution:{...ahead!.payload.execution!,identity:{...f.identity,runEpoch:99}}}}]){
      writeFileSync(f.sidecar,JSON.stringify(changed));await expect(f.workspaces.assertStopped(before,f.identity)).rejects.toThrow('SIDECAR_CHANGED');
      expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(changed);
    }
    writeFileSync(f.sidecar,JSON.stringify(ahead));const unknown=vi.spyOn(runtime,'reconcile').mockResolvedValue({...stopped,writerStopped:false});
    try{await expect(f.workspaces.assertStopped(before,f.identity)).rejects.toThrow('PHYSICAL_STOP_REQUIRED');expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(ahead);}finally{unknown.mockRestore();}
    f.git(f.source,'update-ref','-d','refs/vane/runs/w');await expect(f.workspaces.assertStopped(before,f.identity)).rejects.toThrow('PIN_CHANGED');
    expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(ahead);f.git(f.source,'update-ref','refs/vane/runs/w',f.sha);
    await f.workspaces.assertStopped(before,f.identity);expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(before);
    const task=f.tasks.require('t'),cas=f.store.casWorkspaceTask.bind(f.store);
    const stale=vi.spyOn(f.store,'casWorkspaceTask').mockImplementation((...args)=>{f.store.putTask({...task,requirementRevision:task.requirementRevision+1});return cas(...args);});
    await expect(f.delivery.approve(f.request)).rejects.toThrow('TASK_CAS_FAILED');stale.mockRestore();
    expect(f.workspaces.get('w')).toEqual(before);expect(JSON.parse(readFileSync(f.sidecar,'utf8'))).toEqual(before);
    expect(f.store.getAttentionItem('delivery-approval:human-request')).toBeUndefined();expect(f.tasks.require('t').state).not.toBe('done');
  }finally{vi.restoreAllMocks();await f.close();rmSync(f.root,{recursive:true,force:true});}
});

test('concurrent cross-workspace global approval ID preserves the winner and leaves the loser approvable',async()=>{
  const started=Date.now(),stages:Array<{stage:string;elapsedMs:number;arrived?:number}>=[];
  const diagnostics=process.env.VANE_TEST_CLEANUP_EVIDENCE_DIR,diagnosticFile=`approval-race-${process.pid}-${started}.json`;
  const stage=(name:string,arrived?:number)=>{
    stages.push({stage:name,elapsedMs:Date.now()-started,...(arrived===undefined?{}:{arrived})});
    if(diagnostics)try{mkdirSync(diagnostics,{recursive:true});writeFileSync(join(diagnostics,diagnosticFile),JSON.stringify({label:'approval-race',stages},null,2),{mode:0o600});}catch{/* Evidence I/O preserves the original test behavior. */}
  };
  stage('fixture-start');const f=await verifiedFixture();stage('fixture-verified');try{
    const source2=join(f.root,'source2');f.git(f.root,'clone','--no-hardlinks',f.source,source2);f.git(source2,'config','user.name','fixture');f.git(source2,'config','user.email','fixture@example.invalid');
    f.store.putProject({id:'p2',name:'second repository',cwd:source2});
    f.tasks.create({id:'t2',projectId:'p2',runnerId:'r',goal:'second delivery',cwd:source2,sourceCwd:source2,workspaceMode:'worktree',deliveryContract:'baseline_patch'});
    const copy=await f.workspaces.prepare({taskId:'t2',workspaceId:'w2',operationId:'prepare2',sourceCwd:source2,selectedCommit:f.sha,controlRoot:f.copy.controlRoot});
    stage('second-workspace-prepared');
    f.tasks.bindWorkspace('t2',copy,{workspaceId:'w2',cwd:copy.cwd,baselineSha:f.sha,writeBoundary:copy.cwd});
    const identity={...f.identity,workspaceId:'w2',runId:'run2'},pending={...f.tasks.require('t2'),dispatch:{phase:'pending' as const,dueAt:0,identity}};f.store.putTask(pending);
    await f.dispatcher.begin(pending,new AbortController().signal);const sending={...pending,dispatch:{...pending.dispatch,phase:'sending' as const}};f.store.putTask(sending);
    f.store.putRun({id:'run2',taskId:'t2',runnerId:'r',identity,status:'starting',holdsSlot:true});await f.dispatcher.finalize(sending);
    await runtime.start({operationId:'run2',ownerIncarnation:'owner',workspaceId:'w2',executionIdentity:identity,recordPath:join(copy.controlRoot,'.meta','runtime','w2.json'),command:process.execPath,args:[],cwd:copy.cwd,mode:'cooperative',purpose:'engineering',discoveryRoots:[copy.controlRoot]});
    await f.dispatcher.finish(sending,true);f.store.putRun({id:'run2',taskId:'t2',runnerId:'r',identity,status:'completed',holdsSlot:false});
    f.store.putTask({...f.tasks.require('t2'),dispatch:{...sending.dispatch,phase:'sent'},resource:{status:'idle'},stopStatus:'confirmed',inReview:true});
    const artifact=await f.delivery.freeze({workspaceId:'w2',artifactId:'approval2',identity,targetRef:'refs/heads/main',targetSha:f.targetSha});
    stage('second-artifact-frozen');
    await f.delivery.verify({workspaceId:'w2',identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:[]});
    stage('second-artifact-verified');
    const requests=[f.request,{...f.request,workspaceId:'w2',identity,manifestSha256:artifact.manifestSha256!}],real=f.workspaces.saveDeliveryTask.bind(f.workspaces);let arrived=0,release!:()=>void;
    const barrier=new Promise<void>(resolve=>{release=resolve;}),race=vi.spyOn(f.workspaces,'saveDeliveryTask').mockImplementation(async(...args)=>{stage('approval-at-publication',++arrived);if(arrived===2)release();await barrier;return real(...args);});
    stage('approvals-start');
    const results=await Promise.allSettled(requests.map(request=>f.delivery.approve(request).catch(error=>{release();throw error;})));race.mockRestore();
    stage('approvals-completed');
    expect(results.filter(item=>item.status==='fulfilled')).toHaveLength(1);expect(results.filter(item=>item.status==='rejected')).toHaveLength(1);
    const winner=results.findIndex(item=>item.status==='fulfilled'),loser=1-winner;
    expect((results[loser] as PromiseRejectedResult).reason.message).toContain('APPROVAL_ID_REUSED');
    const losing=f.workspaces.get(requests[loser]!.workspaceId)!;expect(losing.payload.delivery!.phase).toBe('verified');
    expect(JSON.parse(readFileSync(join(losing.controlRoot,'.meta','workspaces',`${losing.id}.json`),'utf8'))).toEqual(losing);
    const saved=f.store.getAttentionItem('delivery-approval:human-request')!;expect(saved.data.workspaceId).toBe(requests[winner]!.workspaceId);
    expect((await f.delivery.approve({...requests[loser]!,approvalRequestId:'unique-loser-request'})).phase).toBe('approved');
    expect(f.store.getAttentionItem('delivery-approval:human-request')).toEqual(saved);
  }finally{await f.close();rmSync(f.root,{recursive:true,force:true});}
});

test('delivery exact approval retry returns the same durable result after restart without another human write',async()=>{
  const f=await fixture({contract:'baseline_patch',runtime,locks});let closed=false;try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'approval',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.targetSha});
    expect((await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:[]})).phase).toBe('verified');
    const request={workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'human-request',note:'Accept frozen patch'};
    await expect(f.delivery.approve({...request,approvalRequestId:''})).rejects.toThrow('APPROVAL_REQUEST_REQUIRED');
    const approved=await f.delivery.approve(request);expect(approved.phase).toBe('approved');expect(f.tasks.require('t').state).toBe('done');
    expect(approved.approval).toMatchObject({approvalRequestId:'human-request',artifactId:'approval',targetSha:f.targetSha,
      manifestSha256:artifact.manifestSha256,targetFilesDigest:artifact.manifest!.targetFilesDigest});
    expect(approved.approval!.targetFilesDigest).toMatch(/^[a-f0-9]{64}$/);
    await f.close();closed=true;
    const store=new RuntimeStore(join(f.root,'runtime.db')),workspaces=new WorkspaceService(store,{runtime,locks}),resources=new ResourceCoordinator();
    const reopened=new DeliveryService(store,workspaces,resources,{runtime});
    try{
    const reordered={...request,identity:{requirementRevision:1,expectedTurnId:'turn',runEpoch:2,runId:'run',ownerIncarnation:'owner',workspaceId:'w'}};
    expect(await reopened.approve(reordered)).toEqual(approved);
    for(const conflict of [{note:'Changed decision'},{manifestSha256:'0'.repeat(64)},{workspaceId:'other'},
      {identity:{...f.identity,runEpoch:3}}])await expect(reopened.approve({...request,...conflict})).rejects.toThrow('APPROVAL_ID_REUSED');
    await expect(reopened.approve({...request,approvalRequestId:'another-request'})).rejects.toThrow('CONTRACT_PENDING');
    const receipts=(store.getTask('t') as ManagedTask).handoff.verified.filter(item=>item&&typeof item==='object'&&'kind' in item&&item.kind==='artifact_delivery_approval');
    expect(receipts).toHaveLength(1);
    }finally{await reopened.close();await workspaces.close();resources.close();store.close();}
  }finally{if(!closed)await f.close();rmSync(f.root,{recursive:true,force:true});}
});
