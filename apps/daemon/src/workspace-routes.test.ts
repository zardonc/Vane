import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore, RunnerRegistry, type WorkspaceRecord } from '@vane/orchestrator';
import { startDaemon } from './server.js';

test.skipIf(process.platform!=='win32')('W01 public daemon prepares and displays actual copy; management IDE and restart preserve its binding',async()=>{
  const parent=resolve('target/issue-28/http-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),dataDir=join(root,'data');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');
  writeFileSync(join(source,'code.txt'),'baseline\n');git('add','.');git('commit','-m','baseline');const sha=git('rev-parse','HEAD');
  const store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'project',cwd:source});store.putTask({id:'t',projectId:'p',kind:'general',cwd:source});
  new RunnerRegistry(store).create({id:'runner',name:'fixture',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  store.putRun({id:'run',taskId:'t',runnerId:'runner',status:'completed',holdsSlot:false,
    identity:{workspaceId:'session-workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1}});store.close();
  const opened:string[]=[],options={dataDir,nativeBinary:resolve('target/debug/vane-mcp.exe'),openWorkspaceIde:async(cwd:string)=>{opened.push(cwd);}};
  let daemon=await startDaemon(options);
  const request=(path:string,body?:unknown,token=daemon.managementToken)=>fetch(daemon.origin+path,{headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  try{
    const scope={projectId:'p',taskId:'t',runId:'run',workspaceId:'session-workspace',role:'Worker',accessMode:'read_only'};
    const credentials=await(await request('/api/session-credentials',scope)).json() as {token:string};
    expect((await request('/api/workspaces',undefined,credentials.token)).status).toBe(403);
    const preparing=await request('/api/workspaces',{taskId:'t',workspaceId:'w1',operationId:'op1',selectedCommit:sha,controlRoot:join(root,'.vane-wt')});
    expect(preparing.status).toBe(201);const workspace=await preparing.json() as WorkspaceRecord;
    expect(workspace.phase).toBe('ready');expect(workspace.cwd).toBe(join(root,'.vane-wt','w1'));expect(workspace.baselineSha).toBe(sha);
    expect((await request('/api/workspaces/w1/ide',{})).status).toBe(200);expect(opened).toEqual([workspace.cwd]);
    expect((await(await request('/api/workspaces?taskId=t')).json() as WorkspaceRecord[])[0]?.cwd).toBe(workspace.cwd);
    expect(readFileSync(join(workspace.cwd,'code.txt'),'utf8')).toBe('baseline\n');
    await daemon.close();daemon=await startDaemon(options);
    const reconciled=await request('/api/workspaces/w1/reconcile',{});expect(reconciled.status).toBe(200);
    expect(await reconciled.json()).toMatchObject({cwd:workspace.cwd,baselineSha:sha,phase:'ready',lastOpId:'op1'});
    expect((await request('/api/workspaces',{taskId:'t',workspaceId:'w1',operationId:'replacement',selectedCommit:sha})).status).toBe(409);
    writeFileSync(join(root,'http-evidence.json'),JSON.stringify(workspace,null,2));
  }finally{await daemon.close();}
});
