import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { expect,test } from 'vitest';
import { RuntimeStore,RunnerRegistry,type ManagedTask,type WorkspaceRecord } from '@vane/orchestrator';
import { startDaemon } from './server.js';

test.skipIf(process.platform!=='win32')('C2/C4/W01/W03 two public daemon Tasks write actual copies concurrently, expose waits and stop the same owned provider',async()=>{
  const parent=resolve('target/issue-29/http-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),dataDir=join(root,'data');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');
  writeFileSync(join(source,'code.txt'),'baseline\n');git('add','.');git('commit','-m','baseline');const sha=git('rev-parse','HEAD'),index=readFileSync(join(source,'.git','index'));
  const provider=join(root,'provider.cjs');writeFileSync(provider,`const fs=require('node:fs'),rl=require('node:readline').createInterface({input:process.stdin});
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');let timer;
rl.on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{mcpCapabilities:{http:true}}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn'}}});fs.writeFileSync('code.txt','copy '+process.cwd()+'\\n');
const Database=require(${JSON.stringify(resolve('packages/orchestrator/node_modules/better-sqlite3'))});const db=new Database(process.env.VANE_WORKSPACE_DB);db.exec('CREATE TABLE evidence(value TEXT)');db.prepare('INSERT INTO evidence VALUES (?)').run(process.cwd());const dbCount=db.prepare('SELECT count(*) AS count FROM evidence').get().count;db.close();
const dependencyCount=Number(fs.readFileSync('node_modules/local/state','utf8'))+1;fs.writeFileSync('node_modules/local/state',String(dependencyCount));
require('node:child_process').spawn(process.execPath,['-e',"const fs=require('node:fs'),net=require('node:net');fs.writeFileSync('child-work','owned descendant');const server=net.createServer(socket=>socket.end('owned-child'));server.listen(0,'127.0.0.1',()=>fs.writeFileSync('child-ready.json',JSON.stringify({pid:process.pid,port:server.address().port,instanceId:'owned-child',ready:true})));"],{stdio:'ignore',windowsHide:true,detached:true});
fs.writeFileSync('writer-ready.json',JSON.stringify({pid:process.pid,cwd:process.cwd(),at:Date.now(),db:process.env.VANE_WORKSPACE_DB,dbCount,dependencyCount}));
timer=setInterval(()=>{if(fs.existsSync('finish')){clearInterval(timer);send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});}},10);}
if(m.method==='turn/interrupt'){clearInterval(timer);send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'interrupted'}}});}
});`);
  const store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'project',cwd:source});
  new RunnerRegistry(store).create({id:'runner',name:'controlled fixture',driverType:'codex_app_server',command:[process.execPath,provider],maxConcurrency:2,contextPolicy:{contextWindowTokens:1000}});store.close();
  const nativeBinary=resolve('target/debug/vane-mcp.exe'),nativeBinarySha256=createHash('sha256').update(readFileSync(nativeBinary)).digest('hex');
  const daemon=await startDaemon({dataDir,nativeBinary,nativeImplementationVersion:'27dab329',workspaceRoots:[join(root,'.vane-wt')],
    authorizeCodeWrite:async(_task,_workspace,runner)=>({platform:'win32',implementationVersion:'27dab329',nativeBinarySha256,evidenceId:'P1R-15-current-native-mechanism-tests',controlledStart:true,ownership:true,physicalStop:true,
      approvalId:'authorized-issue-29-fixture',command:runner.command[0]!,args:runner.command.slice(1)})});
  const request=(path:string,body?:unknown)=>fetch(daemon.origin+path,{headers:{Authorization:'Bearer '+daemon.managementToken,'Content-Type':'application/json'},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  const logs:unknown[]=[];
  const readTask=async(id:string)=>await(await request('/api/tasks/'+id)).json() as ManagedTask;
  async function barrier(check:()=>Promise<boolean>){const end=Date.now()+5000;while(!await check()){if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}}
  try{
    const tasks:ManagedTask[]=[],copies:WorkspaceRecord[]=[];
    for(let n=0;n<3;n++){
      const response=await request('/api/tasks',{projectId:'p',runnerId:'runner',goal:'write isolated code',workspaceMode:'worktree'});expect(response.status).toBe(201);const task=await response.json() as ManagedTask;tasks.push(task);
      const prepared=await request('/api/workspaces',{taskId:task.id,workspaceId:'copy'+n,operationId:'prepare'+n,selectedCommit:sha,controlRoot:join(root,'.vane-wt')});expect(prepared.status).toBe(201);const copy=await prepared.json() as WorkspaceRecord;copies.push(copy);
      expect((await request('/api/tasks/'+task.id+'/workspace',{workspaceId:copy.id,cwd:copy.cwd,baselineSha:sha,writeBoundary:source})).status).toBe(409);
      expect((await request('/api/tasks/'+task.id+'/workspace',{workspaceId:copy.id,cwd:copy.cwd,baselineSha:sha,writeBoundary:copy.cwd})).status).toBe(200);
      mkdirSync(join(copy.cwd,'node_modules','local'),{recursive:true});writeFileSync(join(copy.cwd,'node_modules','local','state'),'0');
    }
    for(const task of tasks)expect((await request('/api/tasks/'+task.id+'/dispatch',{})).status).toBe(200);
    await barrier(async()=>existsSync(join(copies[0]!.cwd,'writer-ready.json'))&&existsSync(join(copies[1]!.cwd,'writer-ready.json'))&&existsSync(join(copies[0]!.cwd,'child-ready.json'))&&existsSync(join(copies[1]!.cwd,'child-ready.json')));
    const resources=await(await request('/api/resources')).json();logs.push(resources);expect(JSON.stringify(resources)).toContain('RunnerSlot');expect(existsSync(join(copies[2]!.cwd,'writer-ready.json'))).toBe(false);
    const active=await readTask(tasks[0]!.id);
    const credential=await(await request('/api/session-credentials',{projectId:'p',taskId:active.id,runId:active.dispatch!.identity.runId,workspaceId:active.workspace.id,role:'Worker',accessMode:'read_only'})).json() as {token:string};
    expect((await fetch(daemon.origin+'/api/resources',{headers:{Authorization:'Bearer '+credential.token}})).status).toBe(403);
    expect((await request('/api/tasks/'+active.id+'/stop',{identity:{...active.dispatch!.identity,ownerIncarnation:'old-owner'}})).status).toBe(400);
    expect((await request('/api/tasks/'+active.id+'/stop',{identity:active.dispatch!.identity})).status).toBe(200);
    await barrier(async()=>existsSync(join(copies[2]!.cwd,'writer-ready.json'))&&existsSync(join(copies[2]!.cwd,'child-ready.json')));
    for(const copy of copies.slice(1))writeFileSync(join(copy.cwd,'finish'),'yes');
    await barrier(async()=>{const values=await Promise.all(tasks.map(task=>readTask(task.id)));logs.push(values);return values.every(task=>task.resource.status==='idle');});
    for(const copy of copies){const ready=JSON.parse(readFileSync(join(copy.cwd,'writer-ready.json'),'utf8')) as {pid:number;db:string;dbCount:number;dependencyCount:number};
      const child=JSON.parse(readFileSync(join(copy.cwd,'child-ready.json'),'utf8')) as {pid:number;port:number;ready:boolean};expect(child.port).toBeGreaterThan(0);expect(child.ready).toBe(true);expect(()=>process.kill(child.pid,0)).toThrow();
      expect(()=>process.kill(ready.pid,0)).toThrow();expect(ready.db).toBe(join(copy.cwd,'.vane-data','workspace.db'));expect(ready.dbCount).toBe(1);expect(ready.dependencyCount).toBe(1);}
    expect(readFileSync(join(source,'code.txt'),'utf8')).toBe('baseline\n');expect(readFileSync(join(source,'.git','index'))).toEqual(index);expect(git('rev-parse','HEAD')).toBe(sha);
    writeFileSync(join(root,'evidence.json'),JSON.stringify({sha,indexBefore:index.toString('hex'),indexAfter:readFileSync(join(source,'.git','index')).toString('hex'),copies,logs},null,2));
  }finally{await daemon.close();}
});

test.skipIf(process.platform!=='win32')('T08/T09/C4 public Replay queues cancel, idle slots release and restart never resends pending batch automatically',async()=>{
  const parent=resolve('target/issue-29/replay-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),dataDir=join(root,'data');mkdirSync(source);
  const script=join(root,'replay.json');writeFileSync(script,JSON.stringify([{type:'permission_requested',request:{requestId:'question',description:'continue',kind:'question'}}]));
  const store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'project',cwd:source});new RunnerRegistry(store).create({id:'replay',name:'replay',driverType:'replay',command:[script],maxConcurrency:1,contextPolicy:{contextWindowTokens:1000}});store.close();
  const options={dataDir,nativeBinary:resolve('target/debug/vane-mcp.exe')};let daemon=await startDaemon(options);
  const request=(path:string,body?:unknown)=>fetch(daemon.origin+path,{headers:{Authorization:'Bearer '+daemon.managementToken,'Content-Type':'application/json'},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  const task=async(id:string)=>await(await request('/api/tasks/'+id)).json() as ManagedTask;
  async function barrier(check:()=>Promise<boolean>){const end=Date.now()+5000;while(!await check()){if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}}
  try{
    const ids:string[]=[];for(let n=0;n<3;n++)ids.push((await(await request('/api/tasks',{projectId:'p',runnerId:'replay',goal:'replay queue'})).json() as ManagedTask).id);
    expect((await request('/api/tasks/'+ids[0]+'/dispatch',{})).status).toBe(200);await barrier(async()=>!!(await task(ids[0]!)).waitingHuman);
    expect((await request('/api/tasks/'+ids[1]+'/dispatch',{})).status).toBe(200);await barrier(async()=>JSON.stringify(await(await request('/api/resources')).json()).includes('resource-2'));
    expect((await request('/api/tasks/'+ids[1]+'/stop',{})).status).toBe(200);await barrier(async()=>!JSON.stringify(await(await request('/api/resources')).json()).includes('resource-2'));
    expect((await task(ids[1]!)).state).toBe('canceled');
    expect((await request('/api/tasks/'+ids[2]+'/dispatch',{mode:'batch'})).status).toBe(200);await daemon.close();daemon=await startDaemon(options);
    expect((await task(ids[2]!)).dispatch?.phase).toBe('canceled_by_restart');expect((await task(ids[2]!)).turns).toBe(0);
    expect((await request('/api/tasks/'+ids[2]+'/dispatch',{})).status).toBe(200);await barrier(async()=>!!(await task(ids[2]!)).waitingHuman);
    const waiting=await task(ids[2]!);expect((await request('/api/tasks/'+ids[2]+'/answer',{identity:waiting.dispatch!.identity,requestId:'question',decision:'allow'})).status).toBe(200);
    await barrier(async()=>(await task(ids[2]!)).resource.status==='idle');expect(await(await request('/api/resources')).json()).toEqual([]);
    writeFileSync(join(root,'evidence.json'),JSON.stringify(await Promise.all(ids.map(id=>task(id))),null,2));
  }finally{await daemon.close();}
});

test.skipIf(process.platform!=='win32').each(['missing','wrong_version','wrong_binary'] as const)('C4 public code dispatch rejects %s native approval evidence before any provider write',async mode=>{
  const parent=resolve('target/issue-29/admission-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),dataDir=join(root,'data');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');writeFileSync(join(source,'code'),'base');git('add','.');git('commit','-m','baseline');const sha=git('rev-parse','HEAD');
  const args=['-e',"require('fs').writeFileSync('unauthorized','bad')"],store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'project',cwd:source});
  new RunnerRegistry(store).create({id:'runner',name:'fixture',driverType:'codex_app_server',command:[process.execPath,...args],contextPolicy:{contextWindowTokens:1000}});store.close();
  const nativeBinary=resolve('target/debug/vane-mcp.exe'),nativeBinarySha256=createHash('sha256').update(readFileSync(nativeBinary)).digest('hex');
  const daemon=await startDaemon({dataDir,nativeBinary,nativeImplementationVersion:'native-version',authorizeCodeWrite:async()=>mode==='missing'?undefined:{platform:process.platform,
    implementationVersion:mode==='wrong_version'?'old-version':'native-version',nativeBinarySha256:mode==='wrong_binary'?'0'.repeat(64):nativeBinarySha256,
    evidenceId:'native',approvalId:'host',controlledStart:true,ownership:true,physicalStop:true,command:process.execPath,args}});
  const request=(path:string,body?:unknown)=>fetch(daemon.origin+path,{headers:{Authorization:'Bearer '+daemon.managementToken,'Content-Type':'application/json'},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  try{const task=await(await request('/api/tasks',{projectId:'p',runnerId:'runner',goal:'never write',workspaceMode:'worktree'})).json() as ManagedTask;
    const copy=await(await request('/api/workspaces',{taskId:task.id,workspaceId:'copy',operationId:'prepare',selectedCommit:sha,controlRoot:join(root,'.vane-wt')})).json() as WorkspaceRecord;
    expect((await request('/api/tasks/'+task.id+'/workspace',{workspaceId:copy.id,cwd:copy.cwd,baselineSha:sha,writeBoundary:copy.cwd})).status).toBe(200);expect((await request('/api/tasks/'+task.id+'/dispatch',{})).status).toBe(200);
    let current=await(await request('/api/tasks/'+task.id)).json() as ManagedTask;const end=Date.now()+5000;while(!current.pauseReason){if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));current=await(await request('/api/tasks/'+task.id)).json() as ManagedTask;}
    expect(current.resource.reason).toBe('WORKSPACE_CODE_WRITE_APPROVAL_REQUIRED');expect(await(await request('/api/resources')).json()).toEqual([]);
    expect(existsSync(join(copy.cwd,'unauthorized'))).toBe(false);expect(readFileSync(join(source,'code'),'utf8')).toBe('base');
  }finally{await daemon.close();}
});
