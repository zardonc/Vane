import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProposalService, RunnerRegistry, RuntimeStore } from '../src/index.js';
const identity={workspaceId:'w',ownerIncarnation:'o',runId:'r',runEpoch:1,expectedTurnId:'t',requirementRevision:1};
const original='---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\nOld advice\n';
const next=original.replace('Old advice','New advice');
const retired=original.replace('status: stable','status: deprecated\nsuperseded_by: new.md');
function fixture(interrupt=false){
  const root=mkdtempSync(join(tmpdir(),'vane-replacement-')),pack=join(root,'pack');mkdirSync(pack);writeFileSync(join(pack,'old.md'),original);
  const store=new RuntimeStore(join(root,'db'));store.putProject({id:'p',name:'P',cwd:root});store.putTask({id:'task',projectId:'p',kind:'kb_maintenance',cwd:root});
  new RunnerRegistry(store).create({id:'runner',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  store.putRun({id:'r',taskId:'task',runnerId:'runner',status:'completed',holdsSlot:false,identity});
  let stopped=false,indexed=0;
  const service=()=>new ProposalService(store,join(root,'artifacts'),()=>({directory:pack}),async()=>({release:async()=>{},onLost:()=>{}}),async()=>{indexed++;},()=>{},()=>false,
    async batch=>{if(interrupt&&!stopped&&batch.items[0]?.state==='new'&&batch.items[1]?.state==='old'){stopped=true;throw new Error('SIMULATED_RESTART');}});
  const proposals=service(),propose=(content=next)=>proposals.proposeReplacement({projectId:'p',taskId:'task',identity,packId:'project',newPath:'new.md',newContent:content,oldPath:'old.md',oldContent:retired,appliesTo:[],evidence:['Reviewed replacement']});
  return {root,pack,store,proposals,propose,service,indexed:()=>indexed,close(){store.close();rmSync(root,{recursive:true,force:true});}};
}
test('S06 same content deduplicates, different patches remain alternatives, old card stays active before approval',()=>{
  const f=fixture();try{const batch=f.propose();expect(f.propose().id).toBe(batch.id);expect(f.propose(next+'Alternative\n').id).not.toBe(batch.id);
    expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);expect(f.proposals.listReplacements('p')).toHaveLength(2);
  }finally{f.close();}
});
test.each([false,true])('S06 approved pair recovers per item after interruption=%s',async interrupt=>{
  const f=fixture(interrupt);try{const batch=f.propose(),approval={identity,batchDigest:batch.digest,approvalRequestId:'approval'};
    if(interrupt){await expect(f.proposals.approveReplacement(batch.id,approval)).rejects.toThrow('SIMULATED_RESTART');
      expect(readFileSync(join(f.pack,'new.md'),'utf8')).toBe(next);expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);}
    const result=await f.service().approveReplacement(batch.id,approval);expect(result.status).toBe('effective');
    expect(result.items.map(item=>item.state)).toEqual(['new','new']);expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(retired);
    expect(f.indexed()).toBe(2);expect((await f.service().approveReplacement(batch.id,approval)).status).toBe('effective');expect(f.indexed()).toBe(2);
  }finally{f.close();}
});
test.each(['old.md','new.md'])('S06 external %s edit during recovery remains a conflict',async path=>{
  const f=fixture(true);try{const batch=f.propose(),approval={identity,batchDigest:batch.digest,approvalRequestId:'approval'};
    await expect(f.proposals.approveReplacement(batch.id,approval)).rejects.toThrow('SIMULATED_RESTART');writeFileSync(join(f.pack,path),'External edit');
    await expect(f.service().approveReplacement(batch.id,approval)).rejects.toThrow('RECOVERY_CONFLICT');expect(readFileSync(join(f.pack,path),'utf8')).toBe('External edit');
    expect(f.proposals.requireReplacement(batch.id).status).toBe('conflict');expect(f.indexed()).toBe(0);
  }finally{f.close();}
});
test('C4 replacement approval binds artifact, identity and both target versions',async()=>{
  const f=fixture();try{const batch=f.propose(),approval={identity,batchDigest:batch.digest,approvalRequestId:'approval'};
    await expect(f.proposals.approveReplacement(batch.id,{...approval,identity:{...identity,requirementRevision:2}})).rejects.toThrow('STALE_IDENTITY');
    await expect(f.proposals.approveReplacement(batch.id,{...approval,batchDigest:'wrong'})).rejects.toThrow('APPROVAL_MISMATCH');
    writeFileSync(f.proposals.require(batch.items[0]!.proposalId).artifactPath,'tampered');
    await expect(f.proposals.approveReplacement(batch.id,approval)).rejects.toThrow('ARTIFACT_CHANGED');expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);
  }finally{f.close();}
});
test('replacement cannot retire an unrelated card or overwrite an existing new card',()=>{
  const f=fixture();try{expect(()=>f.proposals.proposeReplacement({projectId:'p',taskId:'task',identity,packId:'project',newPath:'new.md',newContent:next,oldPath:'old.md',oldContent:retired.replace('superseded_by: new','superseded_by: elsewhere'),appliesTo:[],evidence:[]})).toThrow('INVALID_REPLACEMENT_PAIR');
    writeFileSync(join(f.pack,'new.md'),original);expect(()=>f.propose()).toThrow('REPLACEMENT_NEW_TARGET_EXISTS');
  }finally{f.close();}
});
test('a replacement item cannot bypass the approved pair through single-file approval',async()=>{
  const f=fixture();try{const batch=f.propose(),proposal=f.proposals.require(batch.items[1]!.proposalId);
    await expect(f.proposals.approve(proposal.id,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'bypass'})).rejects.toThrow('REPLACEMENT_BATCH_APPROVAL_REQUIRED');
    expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);
  }finally{f.close();}
});
test('index recovery retries only unfinished items and remains persistent',async()=>{
  const f=fixture();let calls=0,failed=false;
  const service=()=>new ProposalService(f.store,join(f.root,'artifacts'),()=>({directory:f.pack}),async()=>({release:async()=>{},onLost:()=>{}}),async()=>{calls++;if(calls===2&&!failed){failed=true;throw new Error('INDEX_FAILED');}},()=>{});
  try{const batch=f.propose(),approval={identity,batchDigest:batch.digest,approvalRequestId:'index'};
    const partial=await service().approveReplacement(batch.id,approval);expect(partial.status).toBe('not_effective');expect(partial.items.map(item=>item.indexed)).toEqual([true,false]);
    expect((await service().approveReplacement(batch.id,approval)).status).toBe('effective');expect(calls).toBe(3);
  }finally{f.close();}
});
test('native Target lock loss preserves the old card',async()=>{
  const f=fixture();let lose!:()=>void;
  const service=new ProposalService(f.store,join(f.root,'artifacts'),()=>({directory:f.pack}),async()=>({release:async()=>{},onLost:listener=>{lose=listener;}}),async()=>{},()=>{},()=>false,async()=>{lose();});
  try{const batch=f.propose();await expect(service.approveReplacement(batch.id,{identity,batchDigest:batch.digest,approvalRequestId:'lock'})).rejects.toThrow('TARGET_LOCK_LOST');expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);
  }finally{f.close();}
});
test('changed targets before approval cannot be retired',async()=>{
  const f=fixture();try{const batch=f.propose();writeFileSync(join(f.pack,'old.md'),original+'External');
    await expect(f.proposals.approveReplacement(batch.id,{identity,batchDigest:batch.digest,approvalRequestId:'changed'})).rejects.toThrow('TARGET_CHANGED');expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original+'External');
  }finally{f.close();}
});
test('human rejection of an item prevents approving its replacement pair',async()=>{
  const f=fixture();try{const batch=f.propose();f.proposals.reject(batch.items[0]!.proposalId,identity,'Rejected new advice');
    await expect(f.proposals.approveReplacement(batch.id,{identity,batchDigest:batch.digest,approvalRequestId:'rejected'})).rejects.toThrow('PROPOSAL_BLOCKED');expect(readFileSync(join(f.pack,'old.md'),'utf8')).toBe(original);
  }finally{f.close();}
});
