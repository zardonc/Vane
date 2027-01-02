import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProposalService, RunnerRegistry, RuntimeStore } from '@vane/orchestrator';
import { Projects } from './projects.js';
test('S06 unfinished replacement files stay updating and outside default context',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'vane-replacement-index-'))),source=join(root,'source'),pack=join(root,'pack'),data=join(root,'data');mkdirSync(source);mkdirSync(pack);
  writeFileSync(join(source,'code.txt'),'safe');
  const sha=createHash('sha256').update('safe').digest('hex');
  const old=`---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n  anchors: [{path: code.txt, lines: [1, 1], exactLfSha256: ${sha}}]\n---\nReliable advice\n`;
  writeFileSync(join(pack,'old.md'),old);
  const store=new RuntimeStore(join(data,'db')),projects=new Projects(store,data);
  try{
    const {project}=await projects.open(source,[{packId:'p',directory:pack}]);
    const identity={workspaceId:'w',ownerIncarnation:'o',runId:'run',runEpoch:1,expectedTurnId:'t',requirementRevision:1};
    store.putTask({id:'task',projectId:project.id,kind:'kb_maintenance',cwd:root});new RunnerRegistry(store).create({id:'r',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
    store.putRun({id:'run',taskId:'task',runnerId:'r',status:'completed',holdsSlot:false,identity});
    const proposals=new ProposalService(store,join(root,'artifacts'),()=>({directory:pack}),async()=>({release:async()=>{},onLost:()=>{}}),async()=>{},()=>{},()=>false,
      async batch=>{if(batch.items[0]!.state==='new')throw new Error('CRASH_BETWEEN_FILES');});
    const batch=proposals.proposeReplacement({projectId:project.id,taskId:'task',identity,packId:'p',newPath:'new.md',newContent:old,oldPath:'old.md',oldContent:old.replace('status: stable','status: deprecated\nsuperseded_by: new.md'),appliesTo:[],evidence:[]});
    await expect(proposals.approveReplacement(batch.id,{identity,batchDigest:batch.digest,approvalRequestId:'approved-pair'})).rejects.toThrow('CRASH_BETWEEN_FILES');
    const index=projects.index(project.id);index.refresh();expect(index.getFreshness(['p','new'])?.state).toBe('updating');expect(index.getFreshness(['p','old'])?.state).toBe('updating');
    expect(index.search('Reliable').hits).toEqual([]);
  }finally{projects.close();store.close();rmSync(root,{recursive:true,force:true});}
});
