import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { RuntimeStore, RunnerRegistry, type ManagedTask, type WorkspaceRecord } from '@vane/orchestrator';
import type { KnowledgeSearchResult } from '@vane/knowledge-factory';
import { expect, test, vi } from 'vitest';
import type { ContextPreview } from './context.js';
import { startDaemon } from './server.js';

test.skipIf(process.platform!=='win32')('actual copy A binds public dispatch, HTTP and scoped MCP knowledge while main stays B',async()=>{
  const parent=resolve('target/phase1a-review-repairs-227f563/http-fixtures');mkdirSync(parent,{recursive:true});
  const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),pack=join(root,'pack'),dataDir=join(root,'data');
  mkdirSync(source);mkdirSync(pack);
  const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.name','fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(source,'code.txt'),'old');writeFileSync(join(source,'package.json'),'{"scripts":{"build":"echo copyA"}}');git('add','.');git('commit','-m','A');const a=git('rev-parse','HEAD');
  writeFileSync(join(source,'code.txt'),'hello');writeFileSync(join(source,'package.json'),'{"scripts":{"build":"echo mainB"}}');git('add','.');git('commit','-m','B');const b=git('rev-parse','HEAD');
  const rule=(bytes:string,label:string)=>`---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n  anchors: [{path: code.txt, lines: [1, 1], exactLfSha256: ${createHash('sha256').update(bytes).digest('hex')}}]\n---\n${label}\n`;
  writeFileSync(join(pack,'main-b.md'),rule('hello','Main B rule'));writeFileSync(join(pack,'copy-a.md'),rule('old','Copy A rule'));
  const provider=join(root,'provider.cjs');writeFileSync(provider,`const fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
rl.on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{mcpCapabilities:{http:true}}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
if(m.method==='turn/start'){fs.writeFileSync('dispatch-brief.txt',m.params.input[0].text);send({id:m.id,result:{turn:{id:'turn'}}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});}
if(m.method==='turn/interrupt')send({id:m.id,result:{}});
});`);
  const store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'P',cwd:source});
  new RunnerRegistry(store).create({id:'r',name:'controlled provider',driverType:'codex_app_server',command:[process.execPath,provider],contextPolicy:{contextWindowTokens:1000}});store.close();
  const nativeBinary=resolve('target/debug/vane-mcp.exe'),nativeBinarySha256=createHash('sha256').update(readFileSync(nativeBinary)).digest('hex');
  const daemon=await startDaemon({dataDir,nativeBinary,nativeImplementationVersion:'27dab329',workspaceRoots:[join(root,'.vane-wt')],
    authorizeCodeWrite:async(_task,_copy,runner)=>({platform:'win32',implementationVersion:'27dab329',nativeBinarySha256,evidenceId:'controlled-knowledge-regression',
      controlledStart:true,ownership:true,physicalStop:true,approvalId:'authorized-fixture',command:runner.command[0]!,args:runner.command.slice(1)})});
  const client=new Client({name:'knowledge-regression',version:'1'});
  const request=(path:string,body?:unknown,token=daemon.managementToken)=>fetch(daemon.origin+path,{headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  try{
    expect((await request('/api/projects',{cwd:source,packs:[{packId:'project',directory:pack}]})).status).toBe(201);
    const main=await(await request('/api/projects/p/context',{query:'rule'})).json() as ContextPreview;
    expect(main.actual.baseline).toBe(b);expect(main.entries.find(item=>item.key?.[1]==='main-b')?.selected).toBe(true);
    const created=await(await request('/api/tasks',{projectId:'p',runnerId:'r',goal:'Inspect copy knowledge',workspaceMode:'worktree'})).json() as ManagedTask;
    const prepared=await request('/api/workspaces',{taskId:created.id,workspaceId:'copy',operationId:'prepare',selectedCommit:a,controlRoot:join(root,'.vane-wt')});expect(prepared.status).toBe(201);
    const copy=await prepared.json() as WorkspaceRecord;
    expect((await request(`/api/tasks/${created.id}/workspace`,{workspaceId:copy.id,cwd:copy.cwd,baselineSha:a,writeBoundary:copy.cwd})).status).toBe(200);
    expect((await request(`/api/tasks/${created.id}/dispatch`,{})).status).toBe(200);
    let task:ManagedTask=created;await vi.waitFor(async()=>{task=await(await request(`/api/tasks/${created.id}`)).json() as ManagedTask;
      expect(task.resource.status).toBe('idle');expect(task.stopStatus).toBe('confirmed');},{timeout:15000,interval:30});
    const brief=readFileSync(join(copy.cwd,'dispatch-brief.txt'),'utf8');expect(brief).toContain('Copy A rule');expect(brief).not.toContain('Main B rule');
    const identity=task.dispatch!.identity,credential=await(await request('/api/session-credentials',{projectId:'p',taskId:task.id,runId:identity.runId,workspaceId:copy.id,role:'Worker',accessMode:'read_only'})).json() as {token:string};
    await client.connect(new StreamableHTTPClientTransport(new URL(daemon.origin+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${credential.token}`}}}));
    const call=async(name:string,query='rule')=>{const result=await client.callTool({name,arguments:{projectId:'p',query}});expect(result.isError).not.toBe(true);
      return JSON.parse((result.content as {text:string}[])[0]!.text) as unknown;};
    for(const context of [await(await request('/api/projects/p/context',{query:'rule'},credential.token)).json() as ContextPreview,await call('preview_context') as ContextPreview]){
      expect(context.actual).toMatchObject({cwd:copy.cwd,baseline:a});expect(context.entries.find(item=>item.key?.[1]==='main-b')?.selected).toBe(false);
      expect(context.entries.find(item=>item.key?.[1]==='copy-a')?.selected).toBe(true);expect(JSON.stringify(context.facts)).toContain('echo copyA');expect(JSON.stringify(context.facts)).not.toContain('echo mainB');
    }
    expect((await call('search_knowledge') as KnowledgeSearchResult).hits.map(item=>item.document.key)).toEqual([['project','copy-a']]);
    writeFileSync(join(copy.cwd,'code.txt'),'copy-only edit');writeFileSync(join(copy.cwd,'package.json'),'{"scripts":{"build":"echo editedCopy"}}');
    expect((await call('search_knowledge') as KnowledgeSearchResult).hits).toEqual([]);
    const edited=await call('preview_context') as ContextPreview;expect(edited.entries.filter(item=>item.kind==='knowledge').every(item=>!item.selected)).toBe(true);
    const facts=JSON.stringify(await call('lookup_facts','build'));expect(facts).toContain('echo editedCopy');expect(facts).not.toContain('echo mainB');
    expect(git('rev-parse','HEAD')).toBe(b);expect(readFileSync(join(source,'code.txt'),'utf8')).toBe('hello');
  }finally{await client.close();await daemon.close();rmSync(root,{recursive:true,force:true});}
});
