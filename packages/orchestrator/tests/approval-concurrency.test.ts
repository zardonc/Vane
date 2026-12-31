import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProposalService, RunnerRegistry, RuntimeStore } from '../src/index.js';

const identity={workspaceId:'w',ownerIncarnation:'o',runId:'r',runEpoch:1,expectedTurnId:'t',requirementRevision:1};
const original='---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\nOld advice\n';
function fixture(sameRoot:boolean){
  const root=mkdtempSync(join(tmpdir(),'vane-approval-concurrency-')),a=join(root,'a'),b=sameRoot?a:join(root,'b');
  mkdirSync(a);if(b!==a)mkdirSync(b);
  writeFileSync(join(a,'old-a.md'),original);writeFileSync(join(b,'old-b.md'),original);
  const store=new RuntimeStore(join(root,'db'));store.putProject({id:'p',name:'P',cwd:root});
  store.putTask({id:'task',projectId:'p',kind:'kb_maintenance',cwd:root});
  new RunnerRegistry(store).create({id:'runner',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  store.putRun({id:'r',taskId:'task',runnerId:'runner',status:'completed',holdsSlot:false,identity});
  const waiting:(()=>void)[]=[],indexed:string[]=[];
  const service=()=>new ProposalService(store,join(root,'artifacts'),(_project,packId)=>({directory:packId==='a'?a:b}),
    ()=>new Promise(resolve=>waiting.push(()=>resolve({release:async()=>{},onLost:()=>{}}))),
    async proposal=>{indexed.push(proposal.path);},()=>{});
  const proposals=service(),propose=(name:'a'|'b')=>proposals.proposeReplacement({projectId:'p',taskId:'task',identity,packId:name,
    newPath:`new-${name}.md`,newContent:original.replace('Old advice',`New ${name}`),oldPath:`old-${name}.md`,
    oldContent:original.replace('status: stable',`status: deprecated\nsuperseded_by: new-${name}.md`),appliesTo:[],evidence:['Reviewed pair']});
  return {root,a,b,store,proposals,propose,waiting,indexed,service,close(){store.close();rmSync(root,{recursive:true,force:true});}};
}

test.each([false,true])('concurrent replacements reserve one global approval ID with sameRoot=%s',async sameRoot=>{
  const f=fixture(sameRoot);try{
    const a=f.propose('a'),b=f.propose('b'),approval=(digest:string)=>({identity,batchDigest:digest,approvalRequestId:'shared'});
    const first=f.proposals.approveReplacement(a.id,approval(a.digest)),second=f.proposals.approveReplacement(b.id,approval(b.digest));
    const results=Promise.allSettled([first,second]);expect(f.waiting).toHaveLength(2);
    f.waiting[0]!();if(sameRoot)await first;f.waiting[1]!();
    const settled=await results;
    expect(settled.map(item=>item.status)).toEqual(['fulfilled','rejected']);
    expect((settled[1] as PromiseRejectedResult).reason.message).toBe('APPROVAL_ID_REUSED');
    expect(readFileSync(join(f.b,'old-b.md'),'utf8')).toBe(original);
    expect(f.indexed).toEqual(['new-a.md','old-a.md']);
    expect((await f.service().approveReplacement(a.id,approval(a.digest))).status).toBe('effective');
    await expect(f.service().approveReplacement(a.id,{...approval(a.digest),batchDigest:'changed'})).rejects.toThrow('APPROVAL_MISMATCH');
  }finally{f.close();}
});

test.each([[false,false],[false,true],[true,false],[true,true]])(
  'single-file and replacement approval share one durable ID with sameRoot=%s singleFirst=%s',async(sameRoot,singleFirst)=>{
    const f=fixture(sameRoot);try{
      const batch=f.propose('a'),single=f.proposals.propose({projectId:'p',taskId:'task',identity,packId:'b',path:'single.md',
        content:original.replace('Old advice','Single advice'),appliesTo:[],evidence:['Reviewed file']});
      const batchApproval={identity,batchDigest:batch.digest,approvalRequestId:'shared'},
        singleApproval={identity,artifactDigest:single.artifactDigest,targetDigest:single.targetDigest,approvalRequestId:'shared'};
      const operations=singleFirst?[()=>f.proposals.approve(single.id,singleApproval),()=>f.proposals.approveReplacement(batch.id,batchApproval)]
        :[()=>f.proposals.approveReplacement(batch.id,batchApproval),()=>f.proposals.approve(single.id,singleApproval)];
      const first=operations[0]!(),second=operations[1]!(),results=Promise.allSettled([first,second]);
      expect(f.waiting).toHaveLength(2);f.waiting[0]!();await first;f.waiting[1]!();
      const settled=await results;expect(settled.map(item=>item.status)).toEqual(['fulfilled','rejected']);
      expect((settled[1] as PromiseRejectedResult).reason.message).toBe('APPROVAL_ID_REUSED');
      if(singleFirst){
        expect(readFileSync(join(f.a,'old-a.md'),'utf8')).toBe(original);expect(f.indexed).toEqual(['single.md']);
        expect((await f.service().approve(single.id,singleApproval)).status).toBe('effective');
      }else{
        expect(f.proposals.require(single.id).status).toBe('proposed');expect(f.indexed).toEqual(['new-a.md','old-a.md']);
        expect((await f.service().approveReplacement(batch.id,batchApproval)).status).toBe('effective');
      }
    }finally{f.close();}
  });
