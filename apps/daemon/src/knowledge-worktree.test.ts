import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ReplayDriver } from '@vane/agent-gateway';
import type { KnowledgeSearchResult } from '@vane/knowledge-factory';
import { RunnerRegistry, RuntimeStore, SessionManager, TaskService, WorkspaceService } from '@vane/orchestrator';
import type { Principal } from './auth.js';
import type { ContextPreview } from './context.js';
import { KnowledgeQueries } from './knowledge-queries.js';
import { Projects } from './projects.js';

test('dispatch and scoped MCP revalidate selected copy A while main stays at B, including copy-only edits',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'vane-knowledge-worktree-'))),source=join(root,'source'),pack=join(root,'pack'),shared=join(root,'shared'),data=join(root,'data');
  for(const directory of [source,pack,shared,data])mkdirSync(directory);
  const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.name','fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(source,'code.txt'),'old');writeFileSync(join(source,'package.json'),' {"scripts":{"build":"echo copyA"}}');
  git('add','.');git('commit','-m','A');const a=git('rev-parse','HEAD');
  writeFileSync(join(source,'code.txt'),'hello');writeFileSync(join(source,'package.json'),' {"scripts":{"build":"echo mainB"}}');
  git('add','.');git('commit','-m','B');const b=git('rev-parse','HEAD');
  const rule=(bytes:string,label:string,layer='L2')=>`---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: ${layer}\n  anchors: [{path: code.txt, lines: [1, 1], exactLfSha256: ${createHash('sha256').update(bytes).digest('hex')}}]\n---\n${label}\n`;
  writeFileSync(join(pack,'main-b.md'),rule('hello','Main B rule'));writeFileSync(join(pack,'copy-a.md'),rule('old','Copy A rule'));
  writeFileSync(join(shared,'shared-b.md'),rule('hello','Shared source B rule','L3'));
  const store=new RuntimeStore(join(data,'db')),projects=new Projects(store,data),registry=new RunnerRegistry(store);
  registry.create({id:'r',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  const sessions=new SessionManager(store,registry,()=>new ReplayDriver([])),tasks=new TaskService(store,sessions,'owner',async()=>({prompt:'',evidence:{}}),()=>{});
  const workspaces=new WorkspaceService(store,{locks:{acquire:async()=>({release:async()=>{},onLost:()=>{}})}});
  try{
    const {project}=await projects.open(source,[{packId:'project',directory:pack},{packId:'shared',directory:shared,sourceBinding:'shared',anchorDirectory:source}]);
    const task=tasks.create({projectId:project.id,runnerId:'r',goal:'Inspect code',cwd:source,sourceCwd:source,workspaceMode:'worktree'});
    const copy=await workspaces.prepare({taskId:task.id,workspaceId:'copy',operationId:'prepare',sourceCwd:source,selectedCommit:a,controlRoot:join(root,'.vane-wt')});
    tasks.bindWorkspace(task.id,copy,{workspaceId:copy.id,cwd:copy.cwd,baselineSha:a,writeBoundary:copy.cwd});
    const principal:Principal={kind:'session',scope:{projectId:project.id,taskId:task.id,runId:'run',workspaceId:copy.id,role:'Worker',accessMode:'read_only'}};
    const queries=new KnowledgeQueries(projects,()=>[]),args={projectId:project.id,query:'rule'};
    const main=await queries.invoke({kind:'management'},'preview_context',args) as ContextPreview;
    expect(main.actual).toMatchObject({cwd:source,baseline:b});expect(main.entries.find(item=>item.key?.[1]==='main-b')?.selected).toBe(true);
    for(const context of [await queries.prepare(tasks.require(task.id),principal),await queries.invoke(principal,'preview_context',args) as ContextPreview]){
      expect(context.actual).toMatchObject({cwd:copy.cwd,baseline:a});
      expect(context.entries.find(item=>item.key?.[1]==='main-b')?.selected).toBe(false);
      expect(context.entries.find(item=>item.key?.[1]==='copy-a')?.selected).toBe(true);
      expect(JSON.stringify(context.facts)).toContain('echo copyA');expect(JSON.stringify(context.facts)).not.toContain('echo mainB');
      expect(context.anchorIndex.find(item=>item.key[0]==='shared')?.state).toBe('fresh');
    }
    const before=await queries.invoke(principal,'search_knowledge',args) as KnowledgeSearchResult;
    expect(before.hits.map(item=>item.document.key)).toEqual([['project','copy-a']]);
    writeFileSync(join(copy.cwd,'code.txt'),'copy-only edit');
    writeFileSync(join(copy.cwd,'package.json'),' {"scripts":{"build":"echo editedCopy"}}');
    expect((await queries.invoke(principal,'search_knowledge',args) as KnowledgeSearchResult).hits).toEqual([]);
    for(const context of [await queries.prepare(tasks.require(task.id),principal),await queries.invoke(principal,'preview_context',args) as ContextPreview]){
      expect(context.entries.filter(item=>item.kind==='knowledge').every(item=>!item.selected)).toBe(true);
      expect(JSON.stringify(context.facts)).toContain('echo editedCopy');expect(JSON.stringify(context.facts)).not.toContain('echo mainB');
      expect(context.anchorIndex.find(item=>item.key[0]==='shared')?.state).toBe('fresh');
    }
    expect(JSON.stringify(await queries.invoke(principal,'lookup_facts',{...args,query:'build'}))).toContain('echo editedCopy');
    expect(git('rev-parse','HEAD')).toBe(b);
    for(const mode of ['read_only','external_proposal'] as const){
      const other=tasks.create({projectId:project.id,runnerId:'r',goal:'Inspect main',cwd:copy.cwd,sourceCwd:source,workspaceMode:mode});
      expect((await queries.prepare(other,principal)).actual).toMatchObject({cwd:source,baseline:b});
    }
  }finally{await tasks.close();await workspaces.close();projects.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('dispatch and scoped knowledge reject a confirmed copy root replaced by a junction',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'vane-knowledge-redirect-'))),source=join(root,'source'),data=join(root,'data');
  mkdirSync(source);mkdirSync(data);
  const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','user.name','fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(source,'package.json'),'{"scripts":{"build":"echo source"}}');git('add','.');git('commit','-m','baseline');
  const baseline=git('rev-parse','HEAD'),store=new RuntimeStore(join(data,'db')),projects=new Projects(store,data),registry=new RunnerRegistry(store);
  registry.create({id:'r',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  const sessions=new SessionManager(store,registry,()=>new ReplayDriver([])),tasks=new TaskService(store,sessions,'owner',async()=>({prompt:'',evidence:{}}),()=>{});
  const workspaces=new WorkspaceService(store,{locks:{acquire:async()=>({release:async()=>{},onLost:()=>{}})}});
  let copyCwd:string|undefined;
  try{
    const {project}=await projects.open(source),task=tasks.create({projectId:project.id,runnerId:'r',goal:'Inspect copy',cwd:source,sourceCwd:source,workspaceMode:'worktree'});
    const copy=await workspaces.prepare({taskId:task.id,workspaceId:'copy',operationId:'prepare',sourceCwd:source,selectedCommit:baseline,controlRoot:join(root,'.vane-wt')});
    copyCwd=copy.cwd;tasks.bindWorkspace(task.id,copy,{workspaceId:copy.id,cwd:copy.cwd,baselineSha:baseline,writeBoundary:copy.cwd});
    const principal:Principal={kind:'session',scope:{projectId:project.id,taskId:task.id,runId:'run',workspaceId:copy.id,role:'Worker',accessMode:'read_only'}},queries=new KnowledgeQueries(projects,()=>[]);
    expect((await queries.prepare(tasks.require(task.id),principal)).actual.cwd).toBe(copy.cwd);
    renameSync(copy.cwd,join(root,'saved-copy'));symlinkSync(source,copy.cwd,process.platform==='win32'?'junction':'dir');
    expect(()=>queries.prepare(tasks.require(task.id),principal)).toThrow('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');
    for(const name of ['preview_context','search_knowledge','lookup_facts'])
      await expect(queries.invoke(principal,name,{projectId:project.id,query:'build'})).rejects.toThrow('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');
    for(const mode of ['read_only','external_proposal'] as const){
      const other=tasks.create({projectId:project.id,runnerId:'r',goal:'Inspect source',cwd:copy.cwd,sourceCwd:source,workspaceMode:mode});
      expect((await queries.prepare(other,principal)).actual.cwd).toBe(source);
    }
  }finally{
    if(copyCwd&&lstatSync(copyCwd).isSymbolicLink())unlinkSync(copyCwd);
    await tasks.close();await workspaces.close();projects.close();store.close();rmSync(root,{recursive:true,force:true});
  }
});
