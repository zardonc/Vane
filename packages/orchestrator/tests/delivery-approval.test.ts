import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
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
