import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import type { ManagedRunbook, KnowledgeProposal } from '@vane/orchestrator';
import { startDaemon } from './server.js';
const binary=process.env.VANE_TEST_NATIVE_BINARY??resolve('target/debug',process.platform==='win32'?'vane-mcp.exe':'vane-mcp');
test.each(['http','stdio'] as const)('T05/T12 synthetic ACP %s negotiates authenticated MCP through public daemon workflow',async transport=>{
  const root=mkdtempSync(join(tmpdir(),'vane-acp-workflow-')),source=join(root,'source'),pack=join(root,'pack'),data=join(root,'data');mkdirSync(source);mkdirSync(pack);
  writeFileSync(join(pack,'rule.md'),'---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\nSafe knowledge\n');
  let daemon=await startDaemon({dataDir:data,nativeBinary:binary});
  const request=async(path:string,input?:unknown)=>fetch(daemon.origin+path,{headers:{Authorization:`Bearer ${daemon.managementToken}`,'Content-Type':'application/json'},...(input===undefined?{}:{method:'POST',body:JSON.stringify(input)}),signal:AbortSignal.timeout(10000)});
  try{
    const created=await request('/api/projects',{cwd:source,packs:[{packId:'project',directory:pack}]});expect(created.status).toBe(201);
    const {project}=await created.json() as {project:{id:string}};
    expect((await request('/api/runners',{id:'acp',name:'Synthetic ACP',driverType:'acp',command:[process.execPath,'--import',pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,resolve('packages/agent-gateway/tests/acp-mcp-peer.ts'),transport],maxConcurrency:3,contextPolicy:{contextWindowTokens:1000}})).status).toBe(201);
    const response=await request('/api/runbooks',{projectId:project.id,goal:'Produce a rule proposal',writerRunnerIds:['acp','acp','acp']});expect(response.status).toBe(201);
    let book=await response.json() as ManagedRunbook;
    await vi.waitFor(async()=>{book=await(await request(`/api/runbooks/${book.id}`)).json() as ManagedRunbook;expect(book.status).toBe('in_review');},{timeout:45000,interval:40});
    expect(book.outcome).toBe('converged');expect(book.rounds).toHaveLength(1);expect(book.artifacts).toHaveLength(7);
    const proposed=await request(`/api/runbooks/${book.id}/proposals`,{revision:book.revision,artifactDigest:book.artifactDigest,packId:'project',path:'approved.md',appliesTo:[],evidence:['Synthetic ACP workflow']});expect(proposed.status).toBe(201);
    const proposal=await proposed.json() as KnowledgeProposal;
    const approval=await request(`/api/proposals/${proposal.id}/approve`,{identity:proposal.identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'human-cas'});expect(approval.status).toBe(200);expect((await approval.json() as KnowledgeProposal).status).toBe('effective');
    expect(readFileSync(join(pack,'approved.md'),'utf8')).toContain('Synthetic ACP proposal');
    expect((await request(`/api/runbooks/${book.id}/review`,{revision:book.revision,artifactDigest:book.artifactDigest,decision:'accept',note:'Human accepted'})).status).toBe(200);
    await daemon.close();daemon=await startDaemon({dataDir:data,nativeBinary:binary});
    expect((await(await request(`/api/runbooks/${book.id}`)).json() as ManagedRunbook).status).toBe('done');
  }finally{try{await daemon.close();}finally{rmSync(root,{recursive:true,force:true});}}
});
