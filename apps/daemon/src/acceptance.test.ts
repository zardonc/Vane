import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {createHash} from 'node:crypto';
import {directoryKnowledgeSource,directoryKnowledgeWriter} from '@vane/knowledge-factory';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import {rm} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { request as httpRequest } from 'node:http';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { RuntimeStore, RunnerRegistry, type ManagedTask } from '@vane/orchestrator';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium, type Browser } from 'playwright';
import type { ContextPreview } from './context.js';

const repo=resolve(process.cwd()), binary=join(repo,'target','debug',process.platform==='win32'?'vane-mcp.exe':'vane-mcp');
function fixture(runStatus:'completed'|'running'='completed') {
  // Seed the ledger with the same physical identity Projects.open registers.
  const root=realpathSync(mkdtempSync(join(tmpdir(),'vane-daemon-'))), dataDir=join(root,'data'), cwd=join(root,'project'),pack=join(root,'pack');
  mkdirSync(cwd);mkdirSync(pack);
  writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node -e "require(\'fs\').writeFileSync(\'executed\',\'bad\')"'}}));
  writeFileSync(join(cwd,'code.txt'),'before\nhello\nafter');
  const rule=(layer='L2',content='Keep source safe')=>`---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: ${layer}\n  anchors: [{path: code.txt, lines: [2, 2], exactLfSha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824}]\n---\n${content}\n`;
  writeFileSync(join(pack,'rule.md'),rule());
  const store=new RuntimeStore(join(dataDir,'workspace.db'));
  store.putProject({id:'existing',name:'Existing project',cwd});
  store.putTask({id:'task',projectId:'existing',kind:'general',cwd});
  new RunnerRegistry(store).create({id:'runner',name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});
  store.putRun({id:'run',taskId:'task',runnerId:'runner',status:runStatus,holdsSlot:runStatus==='running',
    identity:{workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1}});
  store.close();
  // Await removal so retries can outlive a short Windows cwd/handle release delay.
  return {root,dataDir,cwd,pack,rule,cleanup:()=>rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50})};
}
interface Started {readonly child:ChildProcessWithoutNullStreams;readonly origin:string;readonly token:string;readonly exited:Promise<number|null>;readonly logs:()=>string}
async function launch(dataDir:string,idleMs=30000,ui=false,environment:NodeJS.ProcessEnv={}):Promise<Started> {
  const child=spawn(process.execPath,['--import','tsx',join(repo,'apps/daemon/src/main.ts')],
    {cwd:repo,windowsHide:true,stdio:'pipe',env:{...process.env,VANE_DATA_DIR:dataDir,VANE_NATIVE_BINARY:binary,VANE_IDLE_MS:String(idleMs),
      ...(ui?{VANE_UI_DIST:join(repo,'packages/workbench-ui/build')}:{ }),...environment}});
  let logs='';child.stderr.on('data',chunk=>{logs+=String(chunk);});child.stdout.on('data',chunk=>{logs+=String(chunk);});
  const exited=new Promise<number|null>(resolve=>child.once('close',code=>resolve(code)));
  const lines=createInterface({input:child.stdout});
  try {
    const origin=await new Promise<string>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Daemon startup deadline exceeded')),15000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',()=>{clearTimeout(timer);reject(new Error(`Daemon startup failed: ${logs}`));});
      lines.on('line',line=>{const value=JSON.parse(line) as {type:string;origin:string};if(value.type==='ready'){clearTimeout(timer);resolve(value.origin);}});
    });
    const record=JSON.parse(readFileSync(join(dataDir,'daemon.json'),'utf8')) as {managementToken:string};
    return {child,origin,token:record.managementToken,exited,logs:()=>logs};
  } catch(error){child.kill();await exited;throw error;}finally{lines.close();}
}
async function request(daemon:Started,path:string,body?:unknown,token=daemon.token,extra:Record<string,string>={}) {
  return fetch(daemon.origin+path,{headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...extra},
    ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
}
type TaskResponse=ManagedTask&{primaryAction:string|null};
async function waitForTask(daemon:Started,taskId:string,ready:(task:TaskResponse)=>boolean):Promise<TaskResponse> {
  for(let i=0;i<100;i++){
    const task=await(await request(daemon,`/api/tasks/${taskId}`)).json() as TaskResponse;
    if(ready(task))return task;
    await delay(20);
  }
  throw new Error('Task action did not arrive');
}
async function stop(daemon:Started) {
  if(daemon.child.exitCode===null){try{await request(daemon,'/api/shutdown',{});}catch{/* Already stopping. */}}
  let timedOut=false;
  // Several idle Sessions close sequentially; one Driver can use a five-second fence.
  const timer=setTimeout(()=>{timedOut=true;daemon.child.kill();},45000);
  try{await daemon.exited;if(timedOut)throw new Error('Daemon cleanup deadline exceeded');}finally{clearTimeout(timer);}
}
async function holdTarget(path:string){
  const child=spawn(binary,['lock'],{windowsHide:true,stdio:'pipe'}),lines=createInterface({input:child.stdout});
  child.stdin.on('error',()=>{});const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Target test lock deadline')),4000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});lines.on('line',line=>{const value=JSON.parse(line) as {type:string};
      if(value.type==='acquired'){clearTimeout(timer);resolve();}else if(value.type==='error'){clearTimeout(timer);reject(new Error('Target test lock failed'));}});
    child.stdin.write(JSON.stringify({type:'acquire',operationId:'test-held-target',ownerIncarnation:'test-peer',deadline:Date.now()+3000,
      kind:'target',path,mode:'exclusive'})+'\n');});
  }catch(error){child.kill();await exited;lines.close();throw error;}
  return {release:async()=>{child.stdin.end(JSON.stringify({type:'release',operationId:'test-held-target',ownerIncarnation:'test-peer'})+'\n');
    const timer=setTimeout(()=>child.kill(),3000);try{await exited;}finally{clearTimeout(timer);lines.close();}}};
}
async function openProject(daemon:Started,f:ReturnType<typeof fixture>):Promise<string> {
  const response=await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'project',directory:f.pack}]});
  expect(response.status).toBe(201);const value=await response.json() as {project:{id:string}};return value.project.id;
}

test('read-only task dispatch completes through the daemon with five-state lifecycle and separated handoff',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Inspect code.txt',acceptance:['Report findings'],dispatch:false});
    expect(created.status).toBe(201);
    const task=await created.json() as {id:string;state:string;workspace:{mode:string};primaryAction:string|null};
    expect(task).toMatchObject({state:'draft',workspace:{mode:'read_only'},primaryAction:null});
    expect((await request(daemon,`/api/tasks/${task.id}/dispatch`,{})).status).toBe(200);
    let completed:Record<string,unknown>={};
    for(let attempt=0;attempt<50;attempt++){
      completed=await (await request(daemon,`/api/tasks/${task.id}`)).json() as Record<string,unknown>;
      if(completed.state==='done')break;await delay(20);
    }
    expect(completed).toMatchObject({state:'done',primaryAction:null,resource:{status:'idle'},handoff:{claims:[],unresolved:[]}});
    expect((completed.handoff as {verified:unknown[]}).verified.length).toBeGreaterThan(0);
    expect(readFileSync(join(f.cwd,'code.txt'),'utf8')).toBe('before\nhello\nafter');
    const credential=await (await request(daemon,'/api/session-credentials',{projectId,taskId:'task',runId:'run',workspaceId:'workspace',role:'Worker',accessMode:'read_only'})).json() as {token:string};
    expect((await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Forged task'},credential.token)).status).toBe(403);
    const planned=await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Unconfirmed copy',workspaceMode:'worktree'});
    expect(planned.status).toBe(201);const unconfirmed=await planned.json() as {id:string;state:string};expect(unconfirmed.state).toBe('draft');
    expect((await request(daemon,`/api/tasks/${unconfirmed.id}/dispatch`,{})).status).toBe(409);
    expect(readFileSync(join(f.cwd,'code.txt'),'utf8')).toBe('before\nhello\nafter');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('human review completes explicitly and budget grants allow an identity-bound necessary rerun',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Review source',dispatch:true,
      completionPolicy:'human_review',quotas:{turns:1,automaticContinuations:0}})).json() as {id:string};
    let task=await waitForTask(daemon,created.id,task=>task.primaryAction==='in_review');
    expect(task.primaryAction).toBe('in_review');
    expect((await request(daemon,`/api/tasks/${created.id}/review`,{identity:{...task.dispatch!.identity,runEpoch:99},decision:'accept',note:'Checked'})).ok).toBe(false);
    expect((await request(daemon,`/api/tasks/${created.id}/budget`,{identity:task.dispatch!.identity,reason:'Source changed; rerun required',turns:2})).status).toBe(200);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Recheck source'})).status).toBe(200);
    task=await waitForTask(daemon,created.id,task=>task.turns===2&&task.primaryAction==='in_review');
    expect(task.turns).toBe(2);
    expect((await request(daemon,`/api/tasks/${created.id}/review`,{identity:task.dispatch!.identity,decision:'accept',note:'Acceptance checked against the source'})).status).toBe(200);
    expect(await(await request(daemon,`/api/tasks/${created.id}`)).json()).toMatchObject({state:'done',primaryAction:null,resource:{status:'idle'}});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('Run command observations distinguish zero assertions and invalidate verified facts after source changes',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    writeFileSync(join(f.cwd,'source.cjs'),"module.exports='before\\nhello\\nafter';");
    const testPath=join(f.cwd,'source.test.cjs');writeFileSync(testPath,"const test=require('node:test');const assert=require('node:assert/strict');test('actual source',()=>assert.equal(require('./source.cjs'),'before\\nhello\\nafter'));");
    const skippedPath=join(f.cwd,'skipped.test.cjs');writeFileSync(skippedPath,"require('node:test')('no assertions',{skip:true},()=>{});");
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'observing',name:'Recorded protocol with real tests',driverType:'codex_app_server',
      command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','observe',testPath,skippedPath],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'observing',goal:'Verify real source',dispatch:true})).json() as {id:string};
    let task={} as ManagedTask;
    for(let i=0;i<400;i++){task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;if(task.state==='done'||task.pauseReason)break;await delay(30);}
    expect(task,JSON.stringify(task)).toMatchObject({state:'done'});
    const facts=await(await request(daemon,`/api/projects/${projectId}/facts?mode=inspect`)).json() as {executionObservations:{level:string;collected:number;passed:number;state:string}[]};
    expect(facts.executionObservations,JSON.stringify(facts)).toEqual(expect.arrayContaining([expect.objectContaining({level:'observed',passed:0}),expect.objectContaining({level:'verified',collected:1,passed:1,state:'fresh'})]));
    writeFileSync(join(f.cwd,'code.txt'),'fixed source');
    const changed=await(await request(daemon,`/api/projects/${projectId}/facts?query=source&mode=inspect`)).json() as typeof facts;
    expect(changed.executionObservations.every(item=>item.state==='stale')).toBe(true);
    const defaults=await(await request(daemon,`/api/projects/${projectId}/facts?query=source`)).json() as typeof facts;
    expect(defaults.executionObservations).toEqual([]);
    const handoff=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;
    expect(handoff.handoff.verified.filter(item=>!!item&&typeof item==='object'&&'kind' in item&&item.kind==='execution_observation')).toEqual(expect.arrayContaining([expect.objectContaining({state:'stale'})]));
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test.each(['inert-text','local-helper','alias-helper','loop-loader','loop-ambient','parameter-loader','static-ambient','reflection-ambient','reflection-pattern','external','external-read','ambient','computed-ambient','computed-loader','file-snapshot','package-scope','package-bound','directory-target','typescript','typescript-helper','directory','excluded','dependency','environment'] as const)('execution receipt coverage handles %s inputs without retaining false freshness',async kind=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const testPath=join(kind==='external'?f.root:f.cwd,kind==='typescript'?'coverage.test.cts':'coverage.test.cjs'),skip=join(f.cwd,'skip.test.cjs');
    if(kind==='dependency'){mkdirSync(join(f.cwd,'node_modules'));writeFileSync(join(f.cwd,'node_modules','answer.cjs'),'module.exports=42;');}
    if(['parameter-loader','loop-loader','external-read','ambient','computed-ambient','computed-loader','directory-target','typescript','typescript-helper'].includes(kind))writeFileSync(join(f.root,'settings.txt'),'external');
    if(kind==='excluded'){mkdirSync(join(f.cwd,'.vane'));writeFileSync(join(f.cwd,'.vane','answer.cjs'),'module.exports=42;');}
    writeFileSync(testPath,kind==='dependency'?"require('node:test')('dependency',()=>require('node:assert/strict').equal(require('./node_modules/answer.cjs'),42));":kind==='ambient'?"require('node:test')('ambient',()=>require('node:assert/strict').equal(process.getBuiltinModule('node:fs').readFileSync('../settings.txt','utf8'),'external'));":kind==='external-read'?"require('node:test')('external',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('../settings.txt','utf8'),'external'));":kind==='excluded'?"require('node:test')('excluded',()=>require('node:assert/strict').equal(require('./.vane/answer.cjs'),42));":"require('node:test')('covered',()=>require('node:assert/strict').equal(42,42));");
    writeFileSync(skip,"require('node:test')('skip',{skip:true},()=>{});");
    if(kind==='inert-text')writeFileSync(testPath,"// import this constructor arguments require process\nrequire('node:test')('inert text',()=>require('node:assert/strict').equal('require process','require process'));\n");
    if(kind==='local-helper')writeFileSync(testPath,"const values=[1,2];function answer(){return values.map(x=>x+1).join(',');}require('node:test')('local helper',()=>require('node:assert/strict').equal(answer(),'2,3'));\n");
    if(kind==='alias-helper')writeFileSync(testPath,"const test=require('node:test');function double(test){return test*2;}test('lexical helper',()=>require('node:assert/strict').equal(double(2),4));");
    if(kind==='loop-loader')writeFileSync(testPath,"for(let require of []){} require('node:test')('loop loader',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('../settings.txt','utf8'),'external'));");
    if(kind==='loop-ambient')writeFileSync(testPath,"for(const process of []){} require('node:test')('loop ambient',()=>require('node:assert/strict').ok(process.pid>0));");
    if(kind==='parameter-loader')writeFileSync(testPath,"function read(input=require('node:fs').readFileSync('../settings.txt','utf8')){var require=()=>{};return input;}require('node:test')('parameter loader',()=>require('node:assert/strict').equal(read(),'external'));");
    if(kind==='static-ambient')writeFileSync(testPath,"class Local{static{var process={};}}require('node:test')('static ambient',()=>require('node:assert/strict').ok(process.pid>0));");
    if(kind==='reflection-ambient')writeFileSync(testPath,"const build=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>{}),'constructor').value;const input=build('return process')();require('node:test')('reflection ambient',()=>require('node:assert/strict').ok(input.pid>0));");
    if(kind==='reflection-pattern')writeFileSync(testPath,"const {constructor:build}=()=>{};const input=build('return process')();require('node:test')('reflection pattern',()=>require('node:assert/strict').ok(input.pid>0));");
    if(kind==='computed-ambient')writeFileSync(testPath,"const host=(()=>{})['con'+'structor']('return pro'+'cess')();require('node:test')('computed ambient',()=>require('node:assert/strict').equal(host.getBuiltinModule('node:fs').readFileSync('../settings.txt','utf8'),'external'));");
    if(kind==='computed-loader')writeFileSync(testPath,"require('node:test')('computed loader',()=>require('node:assert/strict').equal(module['requ'+'ire']('node:fs').readFileSync('../settings.txt','utf8'),'external'));");
    if(kind==='file-snapshot'){writeFileSync(join(f.root,'settings.txt'),'42');writeFileSync(testPath,"require('node:test')('external snapshot',context=>context.assert.fileSnapshot(42,'../settings.txt'));");}
    if(kind==='directory-target'){
      rmSync(testPath);mkdirSync(testPath);writeFileSync(join(testPath,'coverage.test.cts'),"require('node:test')('directory target',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('../settings.txt','utf8'),'external'));");
    }
    if(kind==='package-scope'||kind==='package-bound'){
      if(kind==='package-scope'){rmSync(join(f.cwd,'package.json'));writeFileSync(join(f.root,'package.json'),JSON.stringify({type:'commonjs'}));}writeFileSync(join(f.cwd,'answer.js'),'module.exports=42;');
      writeFileSync(testPath,"require('node:test')('inherited package scope',()=>require('node:assert/strict').equal(require('./answer.js'),42));");
    }
    if(kind==='typescript'||kind==='typescript-helper'){
      const external="const settings: string = require('node:fs').readFileSync('../settings.txt','utf8');module.exports=settings;";
      if(kind==='typescript')writeFileSync(testPath,external+"require('node:test')('typescript',()=>require('node:assert/strict').equal(settings,'external'));");
      else{writeFileSync(join(f.cwd,'settings.cts'),external);writeFileSync(testPath,"require('node:test')('typescript helper',()=>require('node:assert/strict').equal(require('./settings.cts'),'external'));");}
    }
    if(kind==='directory'){
      mkdirSync(join(f.cwd,'adapter'));writeFileSync(join(f.cwd,'adapter','package.json'),JSON.stringify({main:'../../outside.cjs'}));
      writeFileSync(join(f.root,'outside.cjs'),"module.exports='external';");
      writeFileSync(testPath,"require('node:test')('directory entry',()=>require('node:assert/strict').equal(require('./adapter'),'external'));");
    }
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'coverage',name:'Real Node inputs',driverType:'codex_app_server',command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','observe',testPath,skip],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'coverage',goal:'Check inputs',dispatch:true})).json() as {id:string};
    let task={} as ManagedTask;for(let i=0;i<400;i++){task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;if(task.state==='done'||task.pauseReason)break;await delay(30);}
    expect(task.state).toBe('done');
    const lookup=async()=>await(await request(daemon!,`/api/projects/${projectId}/facts?mode=inspect&query=coverage`)).json() as {executionObservations:{level:string;state:string;exitCode:number;passed:number}[]};
    expect((await lookup()).executionObservations).toHaveLength(1);
    if(['alias-helper','parameter-loader','static-ambient','reflection-ambient','reflection-pattern','loop-loader','loop-ambient','computed-ambient','computed-loader','file-snapshot','package-scope','directory-target','typescript','typescript-helper','directory'].includes(kind))expect((await lookup()).executionObservations[0]).toMatchObject({exitCode:0,passed:1});
    if(['parameter-loader','static-ambient','reflection-ambient','reflection-pattern','loop-loader','loop-ambient','external','external-read','ambient','computed-ambient','computed-loader','file-snapshot','package-scope','directory-target','typescript','typescript-helper','directory','excluded'].includes(kind)){expect((await lookup()).executionObservations[0]).toMatchObject({level:'observed',state:'unknown'});
      if(kind==='external')writeFileSync(testPath,'changed external file');if(['parameter-loader','loop-loader','external-read','ambient','computed-ambient','computed-loader','file-snapshot','directory-target','typescript','typescript-helper'].includes(kind))writeFileSync(join(f.root,'settings.txt'),'changed');if(kind==='directory')writeFileSync(join(f.root,'outside.cjs'),"module.exports='changed';");if(kind==='excluded')writeFileSync(join(f.cwd,'.vane','answer.cjs'),'module.exports=43;');
      if(kind==='package-scope')writeFileSync(join(f.root,'package.json'),JSON.stringify({type:'module'}));
      expect((await lookup()).executionObservations[0]).toMatchObject({level:'observed',state:'unknown'});}
    else{expect((await lookup()).executionObservations[0]).toMatchObject({level:'verified',state:'fresh'});
      if(kind==='dependency')writeFileSync(join(f.cwd,'node_modules','answer.cjs'),'module.exports=43;');
      else if(kind==='package-bound')writeFileSync(join(f.cwd,'package.json'),JSON.stringify({type:'module'}));
      else{await stop(daemon);daemon=await launch(f.dataDir,30000,false,{NODE_OPTIONS:'--max-old-space-size=2048'});}
      expect((await lookup()).executionObservations[0]?.state).toBe('stale');}
    expect((await(await request(daemon,`/api/projects/${projectId}/facts?query=coverage`)).json() as {executionObservations:unknown[]}).executionObservations).toEqual([]);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test.each(['http','stdio'])('self-managed native Tasks submit proposals through scoped MCP %s across Runs',async transport=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'proposer',name:'Native MCP proposer',driverType:'codex_app_server',command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex',`mcp-propose-${transport}`],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'proposer',goal:'Propose through the configured Vane tool',dispatch:true})).json() as {id:string};
    let task={} as ManagedTask;const completed=async(turn:number)=>{for(let i=0;i<500;i++){task=await(await request(daemon!,`/api/tasks/${created.id}`)).json() as ManagedTask;if(task.turns===turn&&task.state==='done')break;await delay(30);}expect(task.state).toBe('done');};
    await completed(1);expect(task.handoff.claims.join('')).toContain('Proposal submitted with scoped MCP');
    const first=task.dispatch!.identity;
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:first,reason:'Submit under the new Run identity'})).status).toBe(200);await completed(2);
    const proposals=await(await request(daemon,`/api/projects/${projectId}/proposals`)).json() as {identity:{runId:string};status:string}[];
    expect(proposals).toHaveLength(2);expect(proposals.map(proposal=>proposal.identity.runId)).toEqual(expect.arrayContaining([first.runId,task.dispatch!.identity.runId]));
    expect(proposals.every(proposal=>proposal.status==='proposed')).toBe(true);expect(existsSync(join(f.pack,'native-card.md'))).toBe(false);
    expect(readFileSync(join(f.dataDir,'daemon.json'),'utf8')).not.toContain('VANE_SESSION_TOKEN');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('wall-clock quota includes native Session startup and prevents an expired turn',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'slow',name:'Delayed recorded native Session',driverType:'codex_app_server',command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','slow-start'],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'slow',goal:'Expire during startup',dispatch:true,quotas:{wallClockMs:100}})).json() as {id:string};
    let task={} as ManagedTask;for(let i=0;i<500;i++){task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;if(task.stopStatus==='confirmed')break;await delay(30);}
    expect(task).toMatchObject({turns:0,stopStatus:'confirmed',pauseReason:'wall_clock_quota',resource:{status:'idle'},handoff:{claims:[]}});
    expect(task.elapsedMs).toBeGreaterThanOrEqual(2000);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Do not reset consumed startup time'})).status).toBe(200);
    expect(await(await request(daemon,`/api/tasks/${created.id}`)).json()).toMatchObject({turns:0,pauseReason:'quota_exceeded'});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('manual initialization defaults off and managed instructions use the same non-destructive Diff approval',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const original='User rules\r\n\r\nKeep my notes\r\n';writeFileSync(join(f.cwd,'AGENTS.md'),original);
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    expect(await(await request(daemon,`/api/projects/${projectId}/initialization`)).json()).toMatchObject({knowledgePack:false,fastCard:false,agentInstructions:false});
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const response=await request(daemon,`/api/projects/${projectId}/initialization`,{action:'instructions',taskId:'task',identity,instructions:'Use the approved project knowledge.'});
    expect(response.status).toBe(201);const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string;diff:{before:string;after:string}};
    expect(proposal.diff.before).toBe(original);expect(readFileSync(join(f.cwd,'AGENTS.md'),'utf8')).toBe(original);
    const approval={identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'instructions-review'};
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).status).toBe(200);
    const written=readFileSync(join(f.cwd,'AGENTS.md'),'utf8');expect(written.startsWith(original)).toBe(true);expect(written).toContain('<!-- vane:start -->');
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).status).toBe(200);expect(readFileSync(join(f.cwd,'AGENTS.md'),'utf8')).toBe(written);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('lost Replay receipts require reconciliation before continuation and wall-clock stops are confirmed separately',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const lost=join(f.root,'lost.json'),waiting=join(f.root,'waiting.json');writeFileSync(lost,JSON.stringify([{type:'disconnected',writeReceipt:'lost'}]));
    writeFileSync(waiting,JSON.stringify([{type:'permission_requested',request:{requestId:'wait',kind:'question',description:'Wait for a human'}}]));
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));const runners=new RunnerRegistry(store);
    for(const [id,path] of [['lost',lost],['waiting',waiting]])runners.create({id:id!,name:id!,driverType:'replay',command:[path!],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const create=async(runnerId:string,quotas:unknown={})=>await(await request(daemon!,'/api/tasks',{projectId,runnerId,goal:'Bounded read',dispatch:true,quotas})).json() as {id:string};
    const created=await create('lost');let task=await waitForTask(daemon,created.id,task=>task.resource.status==='unknown');
    expect(task.primaryAction).toBe('recovery');
    expect(task.elapsedMs).toBeGreaterThan(0);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Try again'})).ok).toBe(false);
    const reconciliation=await request(daemon,`/api/tasks/${created.id}/reconcile`,{identity:task.dispatch!.identity});expect(reconciliation.status,await reconciliation.text()).toBe(200);
    expect(await(await request(daemon,`/api/tasks/${created.id}`)).json()).toMatchObject({resource:{status:'idle'},stopStatus:'confirmed',primaryAction:'paused'});
    const bounded=await create('waiting',{wallClockMs:30});
    task=await waitForTask(daemon,bounded.id,task=>task.stopStatus==='confirmed');
    expect(task).toMatchObject({state:'active',pauseReason:'wall_clock_quota',stopStatus:'confirmed',resource:{status:'idle'}});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('restarted waiting Replay runs reconcile using their recorded driver despite runner edits',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const script=join(f.root,'restart-wait.json');writeFileSync(script,JSON.stringify([{type:'permission_requested',request:{requestId:'restart-wait',kind:'question',description:'Wait'}}]));
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'restart-wait',name:'Replay',driverType:'replay',command:[script],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'restart-wait',goal:'Wait durably',dispatch:true})).json() as {id:string};
    const task=await waitForTask(daemon,created.id,task=>!!task.waitingHuman);
    expect(task.waitingHuman?.requestId).toBe('restart-wait');
    daemon.child.kill();await daemon.exited;daemon=undefined;
    const edited=new RuntimeStore(join(f.dataDir,'workspace.db'));const runner=edited.getRunner('restart-wait')!;edited.putRunner({...runner,driverType:'codex_app_server'});edited.close();
    daemon=await launch(f.dataDir);
    expect((await request(daemon,`/api/tasks/${created.id}/reconcile`,{identity:task.dispatch!.identity})).status).toBe(200);
    expect(await(await request(daemon,`/api/tasks/${created.id}`)).json()).toMatchObject({resource:{status:'idle'},stopStatus:'confirmed',elapsedMs:expect.any(Number)});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('complementary pitfall cards sharing scope are both recalled and injected',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    for(const [name,advice] of [['validate','Complementary advice: validate input'],['cleanup','Complementary advice: release resources']]){
      const content=f.rule('L2',advice).replace('type: Rule','type: pitfall').replace('layer: L2','layer: L2\n  applies_to: [code.txt]');
      const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:`${name}.md`,content,appliesTo:['code.txt'],evidence:['Reviewed complementary source']});
      expect(response.status).toBe(201);const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
      expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:name})).status).toBe(200);
    }
    for(const mode of ['default','inspect']){
      const response=await request(daemon,`/api/projects/${projectId}/search?query=Complementary&paths=code.txt&mode=${mode}`);
      expect(response.status).toBe(200);const hits=(await response.json() as {hits:{document:{key:string[]};exclusionReasons:string[]}[]}).hits;
      expect(hits.map(hit=>hit.document.key[1]).sort()).toEqual(['cleanup','validate']);
      expect(hits.every(hit=>!hit.exclusionReasons.includes('pitfall:ambiguous_alternatives'))).toBe(true);
    }
    const response=await request(daemon,`/api/projects/${projectId}/context`,{goal:'Use complementary advice',query:'Complementary',scope:{paths:['code.txt']}});
    expect(response.status).toBe(200);const preview=await response.json() as ContextPreview;
    const context=preview.tiers.map(tier=>tier.text).join('\n');
    expect(context).toContain('validate input');expect(context).toContain('release resources');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('external proposal sessions query the source baseline across HTTP and MCP',async()=>{
  const f=fixture();let daemon:Started|undefined;const client=new Client({name:'external-source-review',version:'1'});
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const response=await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Inspect source from proposal workspace',workspaceMode:'external_proposal',completionPolicy:'human_review',dispatch:true});
    expect(response.status).toBe(201);const created=await response.json() as {id:string};
    const task=await waitForTask(daemon,created.id,task=>!!task.inReview),identity=task.dispatch!.identity;
    expect(task.cwd).not.toBe(f.cwd);writeFileSync(join(task.cwd,'code.txt'),'Unrelated output workspace');
    const credential=await request(daemon,'/api/session-credentials',{projectId,taskId:task.id,runId:identity.runId,
      workspaceId:identity.workspaceId,role:'Worker',accessMode:'read_only'});
    expect(credential.status).toBe(201);const token=(await credential.json() as {token:string}).token;
    for(const mode of ['default','inspect']){
      const path=`/api/projects/${projectId}/search?query=safe&mode=${mode}`;
      const management=await(await request(daemon,path)).json() as {hits:{freshness:{state:string}}[]};
      const scoped=await(await request(daemon,path,undefined,token)).json() as typeof management;
      expect(management.hits[0]?.freshness.state).toBe('fresh');expect(scoped).toEqual(management);
    }
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',daemon.origin),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    const search=async()=>{
      const result=await client.callTool({name:'search_knowledge',arguments:{projectId,query:'safe',mode:'inspect'}});
      const content=result.content as {type:string;text?:string}[];
      return JSON.parse(content.find(item=>item.type==='text')!.text!) as {hits:{freshness:{state:string}}[]};
    };
    expect((await search()).hits[0]?.freshness.state).toBe('fresh');
    writeFileSync(join(f.cwd,'code.txt'),'Source changed');
    expect((await search()).hits[0]?.freshness.state).toBe('stale');
    expect((await(await request(daemon,`/api/projects/${projectId}/search?query=safe`,undefined,token)).json() as {hits:unknown[]}).hits).toHaveLength(0);
  }finally{await client.close();if(daemon)await stop(daemon);await f.cleanup();}
});

test.each([
  {name:'independent packs',overrides:[] as string[],excluded:false},
  {name:'one declared override',overrides:['project'],excluded:false},
  {name:'same declared override target',overrides:['project','alternative'],excluded:true},
])('pack-scoped pitfall identities preserve explicit alternatives ($name)',async({overrides,excluded})=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const alternative=join(f.root,'alternative');mkdirSync(alternative);daemon=await launch(f.dataDir);
    const opened=await(await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'project',directory:f.pack},{packId:'alternative',directory:alternative}]})).json() as {project:{id:string}};
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    for(const [packId,advice] of [['project','Use implementation A'],['alternative','Use implementation B']] as const){
      const content=f.rule('L2',advice).replace('type: Rule','type: pitfall').replace('layer: L2','layer: L2\n  applies_to: [code.txt]'+(overrides.includes(packId)?'\n  overrides: shared:base':''));
      const proposal=await(await request(daemon,`/api/projects/${opened.project.id}/proposals`,{taskId:'task',identity,packId,path:'choice.md',content,appliesTo:['code.txt'],evidence:['Source and environment checked']})).json() as {id:string;artifactDigest:string;targetDigest:string};
      expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:packId})).status).toBe(200);
    }
    const search=await(await request(daemon,`/api/projects/${opened.project.id}/search?query=code.txt`)).json() as {hits:{document:{key:string[]};exclusionReasons:string[]}[]};
    expect(search.hits.filter(hit=>hit.document.key[1]==='choice')).toHaveLength(excluded?0:2);
    const inspect=await(await request(daemon,`/api/projects/${opened.project.id}/search?query=code.txt&mode=inspect`)).json() as typeof search;
    const choices=inspect.hits.filter(hit=>hit.document.key[1]==='choice');expect(choices).toHaveLength(2);
    expect(choices.every(hit=>hit.exclusionReasons.includes('pitfall:ambiguous_alternatives')===excluded)).toBe(true);
    const response=await request(daemon,`/api/projects/${opened.project.id}/context`,{goal:'Compare pack-scoped advice',query:'code.txt',scope:{paths:['code.txt']}});
    expect(response.status).toBe(200);const preview=await response.json() as ContextPreview;
    const context=preview.tiers.map(tier=>tier.text).join('\n');
    for(const advice of ['Use implementation A','Use implementation B'])expect(context.includes(advice)).toBe(!excluded);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('content-declared pitfall applicability is included in approved dependency evidence',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    writeFileSync(join(f.cwd,'other.txt'),'other input');daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const content='---\ntype: pitfall\nstatus: stable\nx_vane:\n  layer: L2\n  applies_to: [code.txt]\n---\nRecheck the declared source before using this advice.\n';
    const proposal=await(await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'scoped.md',content,appliesTo:['other.txt'],evidence:['Reviewed both inputs']})).json() as {id:string;artifactDigest:string;targetDigest:string;appliesTo:string[]};
    expect(proposal.appliesTo).toEqual(expect.arrayContaining(['code.txt','other.txt']));
    expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'declared-scope'})).json()).toMatchObject({status:'effective'});
    const search=async(mode='default')=>await(await request(daemon!,`/api/projects/${projectId}/search?query=code.txt&mode=${mode}`)).json() as {hits:{document:{key:string[]};freshness:{state:string}}[]};
    expect((await search()).hits.some(hit=>hit.document.key[1]==='scoped')).toBe(true);
    writeFileSync(join(f.cwd,'code.txt'),'changed declared applicability');
    expect((await search()).hits.some(hit=>hit.document.key[1]==='scoped')).toBe(false);
    expect((await search('inspect')).hits.find(hit=>hit.document.key[1]==='scoped')?.freshness.state).toBe('stale');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test.each(['node:test','E_DATABASE_LOCKED','packages/db/**'])('actual task dispatch recalls approved scoped pitfall %s and excludes changed source',async selector=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    mkdirSync(join(f.cwd,'packages','db'),{recursive:true});writeFileSync(join(f.cwd,'packages','db','source.cjs'),'module.exports=42;');
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const runner=await request(daemon,'/api/runners',{id:'capture',name:'Capture actual Driver input',driverType:'codex_app_server',
      command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,
        join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','capture-context'],contextPolicy:{contextWindowTokens:8192}});
    expect(runner.status).toBe(201);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const advice=`Selector advice ${selector}: preserve the verified source`;
    const content=f.rule('L2',advice).replace('type: Rule','type: pitfall').replace('layer: L2',`layer: L2\n  applies_to: ["${selector}"]`);
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'recall.md',
      content,appliesTo:[selector],evidence:['Reviewed actual source']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
    expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,
      targetDigest:proposal.targetDigest,approvalRequestId:'recall'})).json()).toMatchObject({status:'effective'});
    const goal=`Inspect ${selector} without changing source. `+'Report the current evidence and constraints. '.repeat(50);
    const knowledge=selector.includes('*')?{query:'Selector',scope:{paths:['packages/db/source.cjs']}}:undefined;
    const dispatch=async()=>{
      const response=await request(daemon!,'/api/tasks',{projectId,runnerId:'capture',goal,dispatch:true,...(knowledge?{knowledge}:{})});
      expect(response.status).toBe(201);const created=await response.json() as {id:string};
      const task=await waitForTask(daemon!,created.id,task=>task.state==='done');return task.handoff.claims.join('\n');
    };
    expect(await dispatch()).toContain(advice);
    writeFileSync(join(f.cwd,'code.txt'),'before\nchanged\nafter');
    expect(await dispatch()).not.toContain(advice);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('daemon shutdown waits for every idle Driver before removing its fixture',async()=>{
  const f=fixture();let daemon:Started|undefined;
  const pids:number[]=[];
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    expect((await request(daemon,'/api/runners',{id:'shutdown',name:'Shutdown peer',driverType:'codex_app_server',
      command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,
        join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','capture-context-no-close'],
      maxConcurrency:10,contextPolicy:{contextWindowTokens:8192}})).status).toBe(201);
    for(let i=0;i<10;i++){
      const response=await request(daemon,'/api/tasks',{projectId,runnerId:'shutdown',goal:`Complete task ${i}.`,dispatch:true});
      expect(response.status).toBe(201);const task=await response.json() as {id:string};
      await waitForTask(daemon,task.id,value=>value.state==='done');
    }
    pids.push(...readdirSync(f.cwd).filter(name=>name.startsWith('peer-')).map(name=>Number(name.slice(5))));
    expect(pids).toHaveLength(10);
    await stop(daemon);expect(daemon.child.signalCode,'shutdown must not kill the daemon before Driver cleanup').toBe(null);daemon=undefined;
    expect(pids.filter(pid=>{try{process.kill(pid,0);return true;}catch{return false;}}),'shutdown must release every Driver cwd before cleanup').toEqual([]);
    await f.cleanup();expect(existsSync(f.root)).toBe(false);
  }finally{
    if(daemon)await stop(daemon);
    for(const pid of pids){try{process.kill(pid);}catch{/* Already stopped. */}}
    await f.cleanup();
  }
});

test.skipIf(process.platform!=='win32')('fixture cleanup waits for a transient cwd owner to exit',async()=>{
  const f=fixture(),child=spawn(process.execPath,['-e',"process.stdout.write('ready\\n');setInterval(()=>{},1000)"],
    {cwd:f.cwd,windowsHide:true,stdio:'pipe'});
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  let release:ReturnType<typeof setTimeout>|undefined;
  try{
    await new Promise<void>((resolve,reject)=>{child.stdout.once('data',()=>resolve());child.once('error',reject);});
    release=setTimeout(()=>child.kill(),200);
    await f.cleanup();await exited;expect(existsSync(f.root)).toBe(false);
  }finally{clearTimeout(release);child.kill();await exited;await f.cleanup();}
});

test.skipIf(process.platform!=='win32')('fixture cleanup reports a cwd owner that outlives its retry budget',async()=>{
  const f=fixture(),child=spawn(process.execPath,['-e',"process.stdout.write('ready\\n');setInterval(()=>{},1000)"],
    {cwd:f.cwd,windowsHide:true,stdio:'pipe'});
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  try{
    await new Promise<void>((resolve,reject)=>{child.stdout.once('data',()=>resolve());child.once('error',reject);});
    await expect(f.cleanup()).rejects.toMatchObject({code:expect.stringMatching(/^(EPERM|EBUSY)$/)});
    expect(existsSync(f.root)).toBe(true);
  }finally{child.kill();await exited;await f.cleanup();}
});

test.each(['packages/db/**','node:test','E_DATABASE_LOCKED'])('pitfall selector %s approves and rechecks scoped source inputs',async selector=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    mkdirSync(join(f.cwd,'packages','db'),{recursive:true});writeFileSync(join(f.cwd,'packages','db','source.cjs'),'module.exports=42;');
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f),identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const content=f.rule('L2',`Selector advice ${selector}`).replace('type: Rule','type: pitfall').replace('layer: L2',`layer: L2\n  applies_to: ["${selector}"]`);
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'selector.md',content,appliesTo:[selector],evidence:['Reviewed scoped source']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
    expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'selector'})).json()).toMatchObject({status:'effective'});
    const parameters=selector.includes('*')?'paths=packages%2Fdb%2Fsource.cjs':selector==='node:test'?'tools=node%3Atest':'error=E_DATABASE_LOCKED';
    const search=async(mode='default')=>await(await request(daemon!,`/api/projects/${projectId}/search?query=Selector&mode=${mode}&${parameters}`)).json() as {hits:{document:{key:string[]};freshness:{state:string}}[]};
    expect((await search()).hits.some(hit=>hit.document.key[1]==='selector'),JSON.stringify(await search('inspect'))).toBe(true);
    writeFileSync(join(f.cwd,'packages','db','new.cjs'),'module.exports=43;');
    expect((await search()).hits.some(hit=>hit.document.key[1]==='selector')).toBe(false);
    expect((await search('inspect')).hits.find(hit=>hit.document.key[1]==='selector')?.freshness.state).toBe('stale');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test.each(['project','legacy'])('new approval preserves legacy pending write scopes through daemon restart for pack %s',async legacyPackId=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const cache=join(f.dataDir,'cache',createHash('sha256').update(JSON.stringify(['existing',f.cwd])).digest('hex'));
    const {openLegacyIndexFixture}=await import(pathToFileURL(join(repo,'packages/knowledge-factory/tests/fixtures/legacy-index.ts')).href);
    const packs=[{packId:legacyPackId,directory:f.pack}],legacy=openLegacyIndexFixture({cacheDirectory:cache,sources:directoryKnowledgeSource(packs),writer:directoryKnowledgeWriter(packs)});
    legacy.beginWriteBatch({packId:legacyPackId,paths:['rule.md']});legacy.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',content:f.rule('L2','Do not bypass old scope'),appliesTo:['code.txt'],evidence:['Legacy scope preserved']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
    const approval={identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'preserved-scope'};
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).ok).toBe(false);expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());
    await stop(daemon);daemon=await launch(f.dataDir);
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).ok).toBe(false);expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('manual pack and Librarian starter-card proposals write only after approval',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Prepare starter card',kind:'kb_maintenance',completionPolicy:'human_review',dispatch:true})).json() as {id:string};
    const task=await waitForTask(daemon,created.id,task=>!!task.inReview);
    const generate=async(action:string)=>await(await request(daemon!,`/api/projects/${projectId}/initialization`,{action,taskId:created.id,identity:task.dispatch!.identity,packId:'project'})).json() as {id:string;root:string;path:string;artifactDigest:string;targetDigest:string};
    for(const action of ['pack_inside','pack_outside','fast_card']){
      const proposal=await generate(action);expect(proposal.id).toBeTruthy();expect(existsSync(join(proposal.root,proposal.path))).toBe(false);
      expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity:task.dispatch!.identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:action})).status).toBe(200);
      expect(existsSync(join(proposal.root,proposal.path))).toBe(true);
    }
    writeFileSync(join(f.cwd,'package.json'),JSON.stringify({scripts:{test:'changed declaration'}}));
    const after=await(await request(daemon,`/api/projects/${projectId}/search?query=starter`)).json() as {hits:{document:{key:string[]}}[]};
    expect(after.hits.filter(hit=>hit.document.key[1]==='starter')).toHaveLength(0);
    expect(existsSync(join(f.cwd,'executed'))).toBe(false);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('failed read-only Runs retain failure scope and a repaired source permits a necessary recheck',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const recording=join(f.root,'scope-question.json');writeFileSync(recording,JSON.stringify([{type:'permission_requested',request:{requestId:'question',description:'Read the source?',kind:'question'}}]));
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(store).create({id:'scope',name:'Scope Replay',driverType:'replay',command:[recording],contextPolicy:{contextWindowTokens:1000}});store.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'scope',goal:'Recheck after a fix',frozenPaths:['code.txt'],completionPolicy:'human_review',dispatch:true})).json() as {id:string};
    let task=await waitForTask(daemon,created.id,task=>task.primaryAction==='waiting_human');expect((await request(daemon,`/api/tasks/${created.id}/answer`,{identity:task.dispatch!.identity,requestId:'question',decision:'deny'})).status).toBe(200);task=await waitForTask(daemon,created.id,task=>task.primaryAction==='paused');
    writeFileSync(join(f.cwd,'code.txt'),'repaired source');expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Source repaired; necessary recheck'})).status).toBe(200);
    task=await waitForTask(daemon,created.id,task=>task.primaryAction==='waiting_human');expect(task.repeatMetrics).toEqual({sameBasisRepeats:0,necessaryRechecks:1});
    expect((await request(daemon,`/api/tasks/${created.id}/answer`,{identity:task.dispatch!.identity,requestId:'question',decision:'allow'})).status).toBe(200);await waitForTask(daemon,created.id,task=>task.primaryAction==='in_review');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('budget grants restore continuation and review rejection queues a new requirement revision',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f),created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Review and budget',completionPolicy:'human_review',quotas:{turns:1},dispatch:true})).json() as {id:string};
    let task:ManagedTask=await waitForTask(daemon,created.id,task=>!!task.inReview);expect(task.inReview).toBe(true);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Need another review'})).status).toBe(200);
    task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;expect(task.pauseReason).toBe('quota_exceeded');
    expect((await request(daemon,`/api/tasks/${created.id}/budget`,{identity:task.dispatch!.identity,reason:'Approved extra review',turns:2})).status).toBe(200);
    task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;expect(task.pauseReason).not.toBe('quota_exceeded');
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Use granted quota'})).status).toBe(200);task=await waitForTask(daemon,created.id,task=>!!task.inReview);expect(task.inReview).toBe(true);
    const old=task.dispatch!.identity;
    expect((await request(daemon,`/api/tasks/${created.id}/review`,{identity:old,decision:'revise',note:'Check the changed constraint',recordObservation:true})).status).toBe(200);
    task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;expect(task).toMatchObject({state:'queued',requirementRevision:2,turns:2});expect(task.dispatch).toBeUndefined();
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:old,reason:'Old revision'})).ok).toBe(false);
    const observations=await(await request(daemon,`/api/projects/${projectId}/observations`)).json() as unknown[];expect(observations).toEqual(expect.arrayContaining([expect.objectContaining({layer:'L1',note:'Check the changed constraint'})]));
    expect((await request(daemon,`/api/tasks/${created.id}/dispatch`,{})).status).toBe(200);
    task=await(await request(daemon,`/api/tasks/${created.id}`)).json() as ManagedTask;expect(task).toMatchObject({state:'queued',pauseReason:'quota_exceeded',turns:2,dispatch:{identity:{requirementRevision:2}}});
    expect((await request(daemon,`/api/tasks/${created.id}/budget`,{identity:task.dispatch!.identity,reason:'Fund the revised requirement',turns:3})).status).toBe(200);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch!.identity,reason:'Dispatch the funded revision'})).status).toBe(200);
    task=await waitForTask(daemon,created.id,task=>!!task.inReview);expect(task.inReview).toBe(true);expect(task.dispatch!.identity.requirementRevision).toBe(2);expect(task.dispatch!.identity.runId).not.toBe(old.runId);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('automatic continuation quota counts dispatched continuations and revision rejects prior control identities',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Bounded task',completionPolicy:'human_review',quotas:{turns:3,automaticContinuations:0},dispatch:true})).json() as {id:string};
    let task=await waitForTask(daemon,created.id,task=>task.primaryAction==='in_review');const identity=task.dispatch!.identity;
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity,reason:'Automatic continuation',automatic:true})).status).toBe(200);task=await waitForTask(daemon,created.id,task=>task.primaryAction==='paused');expect(task.automaticContinuations).toBe(0);
    expect((await request(daemon,`/api/tasks/${created.id}/budget`,{identity,reason:'One automatic continuation approved',automaticContinuations:1})).status).toBe(200);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity,reason:'Approved automatic continuation',automatic:true})).status).toBe(200);task=await waitForTask(daemon,created.id,task=>task.primaryAction==='in_review');expect(task.automaticContinuations).toBe(1);
    const latest=task.dispatch!.identity;
    expect((await request(daemon,`/api/tasks/${created.id}/revise`,{identity:latest,goal:'Revised goal',acceptance:['Review the new requirement'],runnerId:'runner'})).status).toBe(200);
    expect((await request(daemon,`/api/tasks/${created.id}/stop`,{identity:latest})).ok).toBe(false);
    expect((await request(daemon,`/api/tasks/${created.id}/dispatch`,{})).status).toBe(200);task=await waitForTask(daemon,created.id,task=>task.primaryAction==='in_review');expect(task.requirementRevision).toBe(2);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('scoped pitfall notes enter L1 with evidence and invalidation context without writing knowledge',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f),before=readFileSync(join(f.pack,'rule.md'),'utf8');
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const scope={projectId,taskId:'task',runId:'run',workspaceId:'workspace',role:'Worker',accessMode:'read_only'};
    const credentials=await(await request(daemon,'/api/session-credentials',scope)).json() as {token:string};
    const note={taskId:'task',identity,kind:'pitfall',appliesTo:['code.txt'],trap:'Observed source mismatch',fix:'Recheck after repair',evidence:['Recorded Run source'],invalidatedBy:'Source or environment changes'};
    expect((await request(daemon,`/api/projects/${projectId}/observations`,note,credentials.token)).status).toBe(201);
    const observations=await(await request(daemon,`/api/projects/${projectId}/observations`)).json() as unknown[];
    expect(observations).toEqual(expect.arrayContaining([expect.objectContaining({layer:'L1',observationKind:'pitfall',appliesTo:['code.txt'],invalidatedBy:note.invalidatedBy,verification:'unverified'})]));
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(before);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('unavailable execution evidence does not block safe read-only dispatch or invent verification',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const opaque=join(f.cwd,'opaque.dat');writeFileSync(opaque,'unknown source alias');linkSync(opaque,join(f.cwd,'opaque-alias.dat'));
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await(await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Read code.txt without executing tests',dispatch:true})).json() as {id:string};
    const task=await waitForTask(daemon,created.id,task=>task.state==='done'||!!task.pauseReason);
    expect(task).toMatchObject({state:'done',resource:{status:'idle'}});
    expect(task.handoff.verified).toEqual(expect.arrayContaining([expect.objectContaining({basis:expect.objectContaining({sourceDigest:'unknown'})})]));
    expect(readFileSync(opaque,'utf8')).toBe('unknown source alias');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('batch countdown is cancelable and restart offers resend only for a confirmed unsent intent',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const create=async()=>await (await request(daemon!,'/api/tasks',{projectId,runnerId:'runner',goal:'Read only',dispatch:true,dispatchMode:'batch'})).json() as
      {id:string;state:string;primaryAction:string;dispatch:{dueAt:number;identity:unknown}};
    const canceled=await create();expect(canceled).toMatchObject({state:'queued',primaryAction:'pending_dispatch'});
    expect(canceled.dispatch.dueAt-Date.now()).toBeGreaterThan(4000);
    const stopped=await (await request(daemon,`/api/tasks/${canceled.id}/stop`,{})).json();
    expect(stopped).toMatchObject({state:'canceled',primaryAction:null,turns:0});
    const pending=await create();await stop(daemon);daemon=await launch(f.dataDir);
    const recovered=await (await request(daemon,`/api/tasks/${pending.id}`)).json();
    expect(recovered).toMatchObject({state:'queued',primaryAction:'resend',turns:0,resource:{status:'idle'},dispatch:{phase:'canceled_by_restart'}});
    expect((await request(daemon,`/api/tasks/${pending.id}/dispatch`,{})).status).toBe(200);
    expect(readFileSync(join(f.cwd,'code.txt'),'utf8')).toBe('before\nhello\nafter');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('human blocking uses exact identity and continuation stops at the turn quota',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const recording=join(f.root,'replay.json');writeFileSync(recording,JSON.stringify([
      {type:'permission_requested',request:{requestId:'question',description:'May I continue reading?'}},
      {type:'text_delta',text:'Agent claims the source looks correct'}]));
    const setup=new RuntimeStore(join(f.dataDir,'workspace.db'));
    new RunnerRegistry(setup).create({id:'human-replay',name:'Recorded human question',driverType:'replay',command:[recording],contextPolicy:{contextWindowTokens:1000}});setup.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const task=await (await request(daemon,'/api/tasks',{projectId,runnerId:'human-replay',goal:'Inspect',dispatch:true,
      completionPolicy:'human_review',quotas:{turns:1}})).json() as {id:string};
    let blocked:{primaryAction:string;dispatch:{identity:Record<string,unknown>}}={primaryAction:'',dispatch:{identity:{}}};
    for(let i=0;i<50;i++){blocked=await (await request(daemon,`/api/tasks/${task.id}`)).json() as typeof blocked;if(blocked.primaryAction==='waiting_human')break;await delay(20);}
    expect(blocked).toMatchObject({state:'active',primaryAction:'waiting_human'});
    expect((await request(daemon,`/api/tasks/${task.id}/answer`,{identity:{...blocked.dispatch.identity,runEpoch:99},requestId:'question',decision:'allow'})).ok).toBe(false);
    expect((await request(daemon,`/api/tasks/${task.id}/answer`,{identity:blocked.dispatch.identity,requestId:'question',decision:'allow'})).status).toBe(200);
    let reviewed:{primaryAction:string;dispatch:{identity:Record<string,unknown>}}={primaryAction:'',dispatch:{identity:{}}};
    for(let i=0;i<50;i++){reviewed=await (await request(daemon,`/api/tasks/${task.id}`)).json() as typeof reviewed;if(reviewed.primaryAction==='in_review')break;await delay(20);}
    expect(reviewed).toMatchObject({state:'active',primaryAction:'in_review',resource:{status:'idle'},handoff:{claims:['Agent claims the source looks correct']}});
    expect((await request(daemon,`/api/tasks/${task.id}/continue`,{identity:reviewed.dispatch.identity,reason:'Check again'})).status).toBe(200);
    const paused=await (await request(daemon,`/api/tasks/${task.id}`)).json();
    expect(paused).toMatchObject({state:'active',primaryAction:'paused',turns:1,pauseReason:'quota_exceeded',dispatch:{identity:reviewed.dispatch.identity}});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('single-file knowledge proposal requires exact human approval and equal-content proposals deduplicate',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const content=f.rule('L2','Human reviewed atomic card');
    const input={taskId:'task',identity,packId:'project',path:'rule.md',content,appliesTo:['code.txt'],evidence:['Human review of the displayed source anchor']};
    const create=await request(daemon,`/api/projects/${projectId}/proposals`,input);expect(create.status).toBe(201);
    const proposal=await create.json() as {id:string;artifactDigest:string;targetDigest:string;identity:typeof identity;status:string;diff:{before:string;after:string}};
    expect(proposal).toMatchObject({status:'proposed',diff:{before:f.rule(),after:content}});
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());
    const duplicate=await (await request(daemon,`/api/projects/${projectId}/proposals`,input)).json() as {id:string};expect(duplicate.id).toBe(proposal.id);
    const alternative=await (await request(daemon,`/api/projects/${projectId}/proposals`,{...input,content:f.rule('L2','Different alternative')})).json() as {id:string};expect(alternative.id).not.toBe(proposal.id);
    const credential=await (await request(daemon,'/api/session-credentials',{projectId,taskId:'task',runId:'run',workspaceId:'workspace',role:'Worker',accessMode:'read_only'})).json() as {token:string};
    const approval={identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'review-1'};
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,approval,credential.token)).status).toBe(403);
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{...approval,artifactDigest:'0'.repeat(64)})).ok).toBe(false);
    const approved=await request(daemon,`/api/proposals/${proposal.id}/approve`,approval);expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({status:'effective'});expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(content);
    expect(await (await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).json()).toMatchObject({status:'effective'});
    const search=await (await request(daemon,`/api/projects/${projectId}/search?query=atomic`)).json() as {hits:unknown[]};expect(search.hits.length).toBe(1);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('single-file indexing recovery reconciles written bytes and preserves an external edit',async()=>{
  const f=fixture();let daemon:Started|undefined,held:Awaited<ReturnType<typeof holdTarget>>|undefined;
  try {
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const propose=async(content:string)=>await (await request(daemon!,`/api/projects/${projectId}/proposals`,{
      taskId:'task',identity,packId:'project',path:'rule.md',content,appliesTo:['code.txt'],evidence:['Reviewed source']})).json() as
      {id:string;artifactDigest:string;targetDigest:string};
    const proposal=await propose(f.rule('L2','Recover this approved card'));
    const approval={identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'recover-1'};
    writeFileSync(join(f.pack,'broken.md'),'---\nx: [\n---\n');
    expect(await (await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).json()).toMatchObject({status:'not_effective'});
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule('L2','Recover this approved card'));
    rmSync(join(f.pack,'broken.md'));
    const beforeReconciliation=await (await request(daemon,`/api/projects/${projectId}/search?query=recover`)).json() as {hits:unknown[]};
    expect(beforeReconciliation.hits).toEqual([]);
    await stop(daemon);daemon=await launch(f.dataDir);
    expect(await (await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).json()).toMatchObject({status:'effective'});
    const conflicting=await propose(f.rule('L2','Second approved card'));
    const second={identity,artifactDigest:conflicting.artifactDigest,targetDigest:conflicting.targetDigest,approvalRequestId:'recover-2'};
    writeFileSync(join(f.pack,'broken.md'),'---\nx: [\n---\n');
    expect(await (await request(daemon,`/api/proposals/${conflicting.id}/approve`,second)).json()).toMatchObject({status:'not_effective'});
    writeFileSync(join(f.pack,'rule.md'),f.rule('L2','External edit must survive'));rmSync(join(f.pack,'broken.md'));
    expect((await request(daemon,`/api/proposals/${conflicting.id}/approve`,second)).ok).toBe(false);
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule('L2','External edit must survive'));
    expect((await (await request(daemon,`/api/projects/${projectId}/proposals`)).json() as {id:string;status:string}[])
      .find(value=>value.id===conflicting.id)).toMatchObject({status:'conflict'});
    const conflict=await(await request(daemon,`/api/proposals/${conflicting.id}/conflict`)).json() as {targetDigest:string;content:string};
    expect(conflict.content).toBe(f.rule('L2','External edit must survive'));
    expect((await request(daemon,`/api/proposals/${conflicting.id}/preserve`,{identity,targetDigest:proposal.targetDigest})).ok).toBe(false);
    held=await holdTarget(f.pack);
    const preserving=request(daemon,`/api/proposals/${conflicting.id}/preserve`,{identity,targetDigest:conflict.targetDigest});
    expect(await Promise.race([preserving.then(()=>true),delay(150).then(()=>false)])).toBe(false);
    const replaying=request(daemon,`/api/proposals/${conflicting.id}/approve`,second);
    expect(await Promise.race([replaying.then(()=>true),delay(100).then(()=>false)])).toBe(false);
    await held.release();held=undefined;
    expect((await preserving).status).toBe(200);expect((await replaying).ok).toBe(false);
    expect((await(await request(daemon,`/api/projects/${projectId}/proposals`)).json() as {id:string;status:string}[]).find(item=>item.id===conflicting.id)?.status).toBe('rejected');
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(conflict.content);
    expect((await request(daemon,`/api/proposals/${conflicting.id}/approve`,second)).ok).toBe(false);
    const rebased=await(await request(daemon,`/api/proposals/${conflicting.id}/rebase`,{identity})).json() as {diff:{before:string};targetDigest:string};
    expect(rebased.diff.before).toBe(conflict.content);expect(rebased.targetDigest).toBe(conflict.targetDigest);
  }finally{await held?.release();if(daemon)await stop(daemon);await f.cleanup();}
});

test('workbench proposal inventory restores an approval ID after an intent-only crash window',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f),identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',content:f.rule('L2','Recover original approval'),appliesTo:['code.txt'],evidence:['Original durable approval']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};const approval={identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'intent-only-original'};
    writeFileSync(join(f.pack,'broken.md'),'---\nx: [\n---\n');expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,approval)).json()).toMatchObject({status:'not_effective'});
    await stop(daemon);daemon=undefined;rmSync(join(f.pack,'broken.md'));writeFileSync(join(f.pack,'rule.md'),f.rule());
    const store=new RuntimeStore(join(f.dataDir,'workspace.db')),record=store.getAttentionItem(`proposal:${proposal.id}`)!,intent=store.getAttentionItem('knowledge-write:intent-only-original')!;
    const {approvalRequestId:_request,...saved}=record.data.proposal as Record<string,unknown>;void _request;
    store.putAttentionItems([{...record,data:{...record.data,proposal:{...saved,status:'proposed'}}},{...intent,data:{...intent.data,phase:'prepared'}}]);store.close();
    daemon=await launch(f.dataDir);
    const recovered=(await(await request(daemon,`/api/projects/${projectId}/proposals`)).json() as {id:string;approvalRequestId?:string;status:string}[]).find(item=>item.id===proposal.id)!;
    expect(recovered).toMatchObject({approvalRequestId:'intent-only-original',status:'writing'});
    expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,{...approval,approvalRequestId:recovered.approvalRequestId})).json()).toMatchObject({status:'effective'});
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule('L2','Recover original approval'));
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('approval rejects a physically replaced pack even when target bytes are identical',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',
      content:f.rule('L2','Must not write replacement pack'),appliesTo:['code.txt'],evidence:['Review original pack']});
    expect(response.status).toBe(201);const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
    renameSync(f.pack,join(f.root,'original-pack'));mkdirSync(f.pack);writeFileSync(join(f.pack,'rule.md'),f.rule());
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,
      targetDigest:proposal.targetDigest,approvalRequestId:'pack-replaced'})).ok).toBe(false);
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());expect(readFileSync(join(f.root,'original-pack','rule.md'),'utf8')).toBe(f.rule());
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('equal proposal content from a later Run keeps a usable current approval identity',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await (await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Inspect before proposing',dispatch:true})).json() as {id:string};
    const done=async()=>{let task:{state:string;dispatch:{identity:Record<string,unknown>}}={state:'',dispatch:{identity:{}}};
      for(let i=0;i<50;i++){task=await (await request(daemon!,`/api/tasks/${created.id}`)).json() as typeof task;if(task.state==='done')return task;await delay(20);}throw new Error('Task did not finish');};
    const first=await done(),content=f.rule('L2','Same patch after a new Run');
    const propose=async(identity:Record<string,unknown>)=>await (await request(daemon!,`/api/projects/${projectId}/proposals`,{
      taskId:created.id,identity,packId:'project',path:'rule.md',content,appliesTo:['code.txt'],evidence:['Checked source']})).json() as
        {id:string;identity:Record<string,unknown>;artifactDigest:string;targetDigest:string};
    await propose(first.dispatch.identity);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:first.dispatch.identity,reason:'New source check'})).status).toBe(200);
    const second=await done(),proposal=await propose(second.dispatch.identity);
    expect(proposal.identity).toEqual(second.dispatch.identity);
    expect((await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity:second.dispatch.identity,
      artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:'current-run'})).status).toBe(200);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('new knowledge writes reject legacy-only metadata and shared L3 targets',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const propose=(content:string)=>request(daemon!,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',content,
      appliesTo:['code.txt'],evidence:['Reviewed source']});
    expect((await propose(f.rule().replace('x_vane:','x_console:'))).ok).toBe(false);
    expect((await propose(f.rule('L3','Shared proposal'))).ok).toBe(false);
    writeFileSync(join(f.pack,'rule.md'),f.rule('L3','Shared existing card'));
    expect((await propose(f.rule('L2','Cannot replace shared target'))).ok).toBe(false);
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule('L3','Shared existing card'));
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('native unvalidated command approval is denied by the read-only task host',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const setup=new RuntimeStore(join(f.dataDir,'workspace.db'));
    new RunnerRegistry(setup).create({id:'native-permission',name:'Recorded native permission',driverType:'codex_app_server',
      command:[process.execPath,'--import',pathToFileURL(join(repo,'node_modules/tsx/dist/loader.mjs')).href,
        join(repo,'packages/agent-gateway/tests/native-peer.ts'),'codex','permission'],contextPolicy:{contextWindowTokens:1000}});setup.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await (await request(daemon,'/api/tasks',{projectId,runnerId:'native-permission',goal:'Read source safely',dispatch:true})).json() as {id:string};
    const task=await waitForTask(daemon,created.id,task=>task.primaryAction==='paused'&&task.resource.status==='idle');
    expect(task).toMatchObject({state:'active',primaryAction:'paused',pauseReason:'permission_not_authorized',resource:{status:'idle'}});
    expect(task.waitingHuman).toBeUndefined();expect(existsSync(join(f.cwd,'executed'))).toBe(false);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('answered questions clear immediately and delayed duplicates cannot answer the next question',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const recording=join(f.root,'questions.json');writeFileSync(recording,JSON.stringify([
      {type:'permission_requested',request:{requestId:'first',description:'First question',kind:'question'}},
      {type:'permission_requested',request:{requestId:'second',description:'Second question',kind:'question'}}]));
    const setup=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(setup).create({id:'questions',name:'Recorded questions',driverType:'replay',
      command:[recording],contextPolicy:{contextWindowTokens:1000}});setup.close();
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await (await request(daemon,'/api/tasks',{projectId,runnerId:'questions',goal:'Read safely',dispatch:true})).json() as {id:string};
    const wait=async(requestId:string)=>{let task:{waitingHuman?:{requestId:string};dispatch:{identity:Record<string,unknown>}}={dispatch:{identity:{}}};
      for(let i=0;i<50;i++){task=await (await request(daemon!,`/api/tasks/${created.id}`)).json() as typeof task;if(task.waitingHuman?.requestId===requestId)return task;await delay(20);}throw new Error('Question did not arrive');};
    const first=await wait('first'),answer={identity:first.dispatch.identity,requestId:'first',decision:'allow'};
    const response=await request(daemon,`/api/tasks/${created.id}/answer`,answer);expect(response.status).toBe(200);
    const resumed=await response.json() as {primaryAction:string|null;waitingHuman?:unknown};expect(resumed.waitingHuman).toBeUndefined();expect(resumed.primaryAction).toBe(null);
    const second=await wait('second');expect((await request(daemon,`/api/tasks/${created.id}/answer`,answer)).ok).toBe(false);
    expect((await request(daemon,`/api/tasks/${created.id}/answer`,{identity:second.dispatch.identity,requestId:'second',decision:'allow'})).status).toBe(200);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('approval waiting on a real Target lock rejects an execution identity that changed during the wait',async()=>{
  const f=fixture();let daemon:Started|undefined,held:Awaited<ReturnType<typeof holdTarget>>|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await (await request(daemon,'/api/tasks',{projectId,runnerId:'runner',goal:'Inspect',dispatch:true})).json() as {id:string};
    let task:{state:string;dispatch:{identity:Record<string,unknown>}}={state:'',dispatch:{identity:{}}};
    for(let i=0;i<50;i++){task=await (await request(daemon,`/api/tasks/${created.id}`)).json() as typeof task;if(task.state==='done')break;await delay(20);}
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:created.id,identity:task.dispatch.identity,packId:'project',path:'rule.md',
      content:f.rule('L2','Old execution must not write'),appliesTo:['code.txt'],evidence:['Checked old execution']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};held=await holdTarget(f.pack);
    const pending=request(daemon,`/api/proposals/${proposal.id}/approve`,{identity:task.dispatch.identity,artifactDigest:proposal.artifactDigest,
      targetDigest:proposal.targetDigest,approvalRequestId:'waiting-old-run'});
    expect(await Promise.race([pending.then(()=>true),delay(100).then(()=>false)])).toBe(false);
    expect((await request(daemon,`/api/tasks/${created.id}/continue`,{identity:task.dispatch.identity,reason:'New requirement'})).status).toBe(200);
    await held.release();held=undefined;expect((await pending).ok).toBe(false);expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());
  }finally{await held?.release();if(daemon)await stop(daemon);await f.cleanup();}
});

test('approval waiting on a real Target lock rejects a remounted knowledge pack',async()=>{
  const f=fixture();let daemon:Started|undefined,held:Awaited<ReturnType<typeof holdTarget>>|undefined;
  try{
    daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',
      content:f.rule('L2','Obsolete mount must not write'),appliesTo:['code.txt'],evidence:['Reviewed mount']});expect(response.status).toBe(201);
    const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};held=await holdTarget(f.pack);
    const pending=request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,
      targetDigest:proposal.targetDigest,approvalRequestId:'waiting-old-mount'});
    expect(await Promise.race([pending.then(()=>true),delay(100).then(()=>false)])).toBe(false);
    const next=join(f.root,'next-pack');mkdirSync(next);writeFileSync(join(next,'rule.md'),f.rule());
    expect((await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'project',directory:next}]})).status).toBe(201);
    await held.release();held=undefined;expect((await pending).ok).toBe(false);
    expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule());expect(readFileSync(join(next,'rule.md'),'utf8')).toBe(f.rule());
  }finally{await held?.release();if(daemon)await stop(daemon);await f.cleanup();}
});

test('active stop requires the exact execution identity while pending countdown cancellation remains separate',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    const recording=join(f.root,'stop-question.json');writeFileSync(recording,JSON.stringify([
      {type:'permission_requested',request:{requestId:'stop-question',description:'Wait for the user',kind:'question'}}]));
    const setup=new RuntimeStore(join(f.dataDir,'workspace.db'));new RunnerRegistry(setup).create({id:'stop-question',name:'Recorded stop boundary',driverType:'replay',
      command:[recording],contextPolicy:{contextWindowTokens:1000}});setup.close();daemon=await launch(f.dataDir);const projectId=await openProject(daemon,f);
    const created=await (await request(daemon,'/api/tasks',{projectId,runnerId:'stop-question',goal:'Wait safely',dispatch:true})).json() as {id:string};
    let task:{primaryAction:string;dispatch:{identity:Record<string,unknown>}}={primaryAction:'',dispatch:{identity:{}}};
    for(let i=0;i<50;i++){task=await (await request(daemon,`/api/tasks/${created.id}`)).json() as typeof task;if(task.primaryAction==='waiting_human')break;await delay(20);}
    expect((await request(daemon,`/api/tasks/${created.id}/stop`,{})).ok).toBe(false);
    expect((await request(daemon,`/api/tasks/${created.id}/stop`,{identity:{...task.dispatch.identity,runEpoch:99}})).ok).toBe(false);
    expect(await (await request(daemon,`/api/tasks/${created.id}`)).json()).toMatchObject({primaryAction:'waiting_human'});
    expect((await request(daemon,`/api/tasks/${created.id}/stop`,{identity:task.dispatch.identity})).status).toBe(200);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('real daemon preserves a nonempty ledger and denies unauthenticated and forged HTTP identities',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);
    const status=await (await request(daemon,'/api/status')).json() as {storage:{journalMode:string;synchronous:number};projects:{id:string}[]};
    expect(status.storage).toMatchObject({journalMode:'wal',synchronous:2});expect(status.projects.map(p=>p.id)).toEqual(['existing']);
    expect((await request(daemon,'/api/status',undefined,'wrong')).status).toBe(401);
    const forgedHost=await new Promise<number>((resolve,reject)=>{
      const raw=httpRequest(daemon!.origin+'/api/status',{headers:{Host:'evil.example',Authorization:`Bearer ${daemon!.token}`}},response=>{
        response.resume();resolve(response.statusCode!);});raw.on('error',reject);raw.end();
    });
    expect(forgedHost).toBe(403);
    expect((await request(daemon,'/api/status',undefined,daemon.token,{Origin:'http://evil.example'})).status).toBe(403);
    const id=await openProject(daemon,f);expect(id).toBe('existing');
    const scope={projectId:id,taskId:'task',runId:'run',workspaceId:'workspace',role:'Worker',accessMode:'read_only'};
    const credential=await request(daemon,'/api/session-credentials',scope);expect(credential.status).toBe(201);
    const {token}=await credential.json() as {token:string};
    expect((await request(daemon,`/api/projects/${id}/search?query=safe`,undefined,token)).status).toBe(200);
    for(const path of ['/api/status',`/api/projects/other/search?query=safe`,`/api/projects/${id}/approvals`,`/api/projects/${id}/search?workspaceId=forged`])
      expect((await request(daemon,path,undefined,token)).status).toBe(403);
    expect((await request(daemon,'/api/session-credentials',{...scope,role:'Librarian'})).status).toBe(403);
    expect((await request(daemon,'/api/session-credentials',{...scope,accessMode:'external_proposal'})).status).toBe(400);
    expect((await request(daemon,'/api/session-credentials',{...scope,accessMode:'write'})).status).toBe(400);
    expect((await request(daemon,'/api/lifecycle',{tray:true},token)).status).toBe(403);
    const transport=await (await request(daemon,'/api/mcp-transport',{streamableHttp:'unknown',stdio:'supported'})).json() as {transport:string};
    expect(transport.transport).toBe('stdio_bridge');
    expect(existsSync(join(f.cwd,'executed'))).toBe(false);expect(daemon.logs().includes(daemon.token)).toBe(false);expect(daemon.logs().includes(token)).toBe(false);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('simultaneous cold starters attach to one native-locked writer',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const results=await Promise.allSettled([launch(f.dataDir),launch(f.dataDir)]);
    const writers=results.filter((result):result is PromiseFulfilledResult<Started>=>result.status==='fulfilled');
    expect(writers.length).toBe(1);daemon=writers[0]!.value;
    const attached=results.find(result=>result.status==='rejected') as PromiseRejectedResult;
    expect(String(attached.reason).includes('"type":"attached"')).toBe(true);
    expect((await request(daemon,'/api/status')).status).toBe(200);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('a malformed incumbent connection record produces a safe CLI failure without leaking credentials',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const path=join(f.dataDir,'daemon.json'),original=readFileSync(path,'utf8');
    const marker='PRIVATE_HEADER_SENTINEL\ninvalid';
    writeFileSync(path,JSON.stringify({...JSON.parse(original),managementToken:marker}));
    try {await launch(f.dataDir);throw new Error('Malformed record was accepted');}
    catch(error){expect(String(error).includes(marker)).toBe(false);expect(String(error).includes('"error":"DAEMON_UNAVAILABLE"')).toBe(true);}
    finally{writeFileSync(path,original);}
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('unsafe linked ledgers and failed credential publication release the startup lock safely',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const alias=join(f.root,'ledger-alias.db');linkSync(join(f.dataDir,'workspace.db'),alias);
    await expect(launch(f.dataDir)).rejects.toThrow('INVALID_DATA_FILE');rmSync(alias);
    mkdirSync(join(f.dataDir,'daemon.json'));
    await expect(launch(f.dataDir)).rejects.toThrow('DAEMON_UNAVAILABLE');rmSync(join(f.dataDir,'daemon.json'),{recursive:true});
    daemon=await launch(f.dataDir);
    const projects=await (await request(daemon,'/api/projects')).json() as {id:string}[];
    expect(projects.map(project=>project.id)).toEqual(['existing']);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

async function connect(daemon:Started,token=daemon.token) {
  const socket=new WebSocket(daemon.origin.replace('http:','ws:')+'/ws',['vane',`vane-auth.${token}`],{headers:{Origin:daemon.origin}});
  socket.on('error',()=>{});
  await new Promise<void>((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  return socket;
}
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
test('real UI WebSockets reconnect and tray leases keep the daemon alive until idle',async()=>{
  const f=fixture();let daemon:Started|undefined;let socket:WebSocket|undefined;
  try {
    daemon=await launch(f.dataDir,500);socket=await connect(daemon);
    await delay(1200);expect(daemon.child.exitCode).toBe(null);
    socket.close();await new Promise<void>(resolve=>socket!.once('close',resolve));socket=await connect(daemon);
    expect((await request(daemon,'/api/lifecycle',{tray:true})).status).toBe(200);
    socket.close();socket=undefined;await delay(1200);expect(daemon.child.exitCode).toBe(null);
    await request(daemon,'/api/lifecycle',{tray:false});expect(await daemon.exited).toBe(0);
    expect(existsSync(join(f.dataDir,'daemon.json'))).toBe(false);expect(existsSync(join(f.dataDir,'explicit_shutdown'))).toBe(false);
  }finally{socket?.terminate();if(daemon)await stop(daemon);await f.cleanup();}
});

test('active Runs keep the daemon alive and explicit shutdown prevents automatic wake',async()=>{
  const f=fixture('running');let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir,500);await delay(1300);expect(daemon.child.exitCode).toBe(null);
    await stop(daemon);expect(existsSync(join(f.dataDir,'explicit_shutdown'))).toBe(true);
    const automatic=spawn(process.execPath,['--import','tsx',join(repo,'apps/daemon/src/main.ts'),'--automatic'],
      {cwd:repo,windowsHide:true,stdio:'pipe',env:{...process.env,VANE_DATA_DIR:f.dataDir,VANE_NATIVE_BINARY:binary}});
    let error='';automatic.stderr.on('data',chunk=>{error+=String(chunk);});
    const code=await new Promise<number|null>(resolve=>automatic.once('close',resolve));expect(code).toBe(1);expect(error).toContain('DAEMON_UNAVAILABLE');
    daemon=await launch(f.dataDir);expect(existsSync(join(f.dataDir,'explicit_shutdown'))).toBe(false);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('the shared UI client normalizes a trailing slash and keeps the real daemon alive',async()=>{
  const f=fixture();let daemon:Started|undefined,unsubscribe:(()=>void)|undefined;
  try {
    daemon=await launch(f.dataDir,800);
    const {createWorkbenchClient}=await import(pathToFileURL(join(repo,'packages/workbench-ui/dist/client.js')).href);
    const client=createWorkbenchClient(`${daemon.origin}/`,daemon.token),events:string[]=[];
    await client.request('/api/status');unsubscribe=client.subscribe((state:string)=>events.push(state));
    await delay(1900);
    expect(events).toContain('connected');expect(daemon.child.exitCode).toBe(null);
    await client.request('/api/status');unsubscribe!();unsubscribe=undefined;
    expect(await daemon.exited).toBe(0);
  }finally{unsubscribe?.();if(daemon)await stop(daemon);await f.cleanup();}
});

test.skipIf(process.platform!=='win32')('Doctor launches a Windows command wrapper through the real daemon',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const cli=join(f.root,'CLI space & %VANE_DOCTOR_TEST_EXPAND%');mkdirSync(cli);
    writeFileSync(join(cli,'codex.cmd'),'@echo off\r\nif "%~1"=="--version" (echo codex-cli 1.2.3 & exit /b 0)\r\nif not "%~1"=="app-server" exit /b 2\r\n"%VANE_DOCTOR_TEST_NODE%" --import "%VANE_DOCTOR_TEST_LOADER%" "%VANE_DOCTOR_TEST_PEER%" codex\r\n');
    const pwsh=(process.env.PATH??'').split(';').find(directory=>existsSync(join(directory,'pwsh.exe')));expect(pwsh).toBeDefined();
    const loader=join(repo,'node_modules/tsx/dist/loader.mjs');expect(existsSync(loader)).toBe(true);
    daemon=await launch(f.dataDir,30000,false,{PATH:`${cli};${dirname(process.execPath)};${join(process.env.SystemRoot??'C:/Windows','System32')};${pwsh}`,PATHEXT:'.EXE;.CMD;.BAT',
      VANE_DOCTOR_TEST_NODE:process.execPath,VANE_DOCTOR_TEST_PEER:join(repo,'packages/agent-gateway/tests/native-peer.ts'),
      VANE_DOCTOR_TEST_LOADER:pathToFileURL(loader).href,VANE_DOCTOR_TEST_EXPAND:'unexpected'});
    const id=await openProject(daemon,f),response=await request(daemon,`/api/projects/${id}/doctor`);expect(response.status).toBe(200);
    const reports=await response.json() as {entries:{version?:string;support:string;handshake:{status:string}}[]}[];
    expect(reports[0]?.entries).toHaveLength(1);
    expect(reports[0]?.entries[0]).toMatchObject({version:'1.2.3',support:'supported',handshake:{status:'ok'}});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test.skipIf(process.platform!=='darwin')('daemon bootstrap and Doctor retain the recovered macOS login PATH',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const cli=join(f.root,'login bin'),shell=join(f.root,'login-shell');mkdirSync(cli);
    writeFileSync(shell,'#!/bin/sh\nprintf "%s" "$VANE_DOCTOR_TEST_LOGIN_PATH"\n',{mode:0o755});
    writeFileSync(join(cli,'codex'),'#!/bin/sh\nif [ "$1" = "--version" ]; then printf "codex-cli 1.2.3\\n"; exit 0; fi\n[ "$1" = "app-server" ] || exit 2\nexec node --import "$VANE_DOCTOR_TEST_LOADER" "$VANE_DOCTOR_TEST_PEER" codex\n',{mode:0o755});
    const loader=join(repo,'node_modules/tsx/dist/loader.mjs');expect(existsSync(loader)).toBe(true);
    daemon=await launch(f.dataDir,30000,false,{PATH:'/usr/bin:/bin',SHELL:shell,
      VANE_DOCTOR_TEST_LOGIN_PATH:`${cli}:${dirname(process.execPath)}:/usr/bin:/bin`,
      VANE_DOCTOR_TEST_LOADER:pathToFileURL(loader).href,VANE_DOCTOR_TEST_PEER:join(repo,'packages/agent-gateway/tests/native-peer.ts')});
    const id=await openProject(daemon,f),response=await request(daemon,`/api/projects/${id}/doctor`);expect(response.status).toBe(200);
    const reports=await response.json() as {entries:{version?:string;support:string;handshake:{status:string}}[]}[];
    expect(reports[0]?.entries).toHaveLength(1);
    expect(reports[0]?.entries[0]).toMatchObject({version:'1.2.3',support:'supported',handshake:{status:'ok'}});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('standard MCP HTTP and stdio clients use current schemas and deny cross-project tools',async()=>{
  const f=fixture();let daemon:Started|undefined;const clients:Client[]=[];
  try {
    daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const http=new Client({name:'vane-acceptance',version:'1.0.0'});clients.push(http);
    await http.connect(new StreamableHTTPClientTransport(new URL(daemon.origin+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${daemon.token}`}}}));
    const tools=await http.listTools();expect(tools.tools.map(tool=>tool.name)).toEqual(['lookup_facts','preview_context','search_knowledge','flag_observation','propose_knowledge_patch']);
    const result=await http.callTool({name:'preview_context',arguments:{projectId:id,goal:'Read-only check',tier2Bytes:128,handoff:{verified:'source checked',unresolved:'none',next:'review'}}});
    expect(result.isError).not.toBe(true);
    const content=result.content as {type:string;text:string}[];const preview=JSON.parse(content[0]!.text) as ContextPreview;
    const profile=JSON.parse(preview.tiers[0]!.text) as {tools:{name:string;inputSchema:unknown}[]};
    expect(profile.tools.map(tool=>({name:tool.name,inputSchema:tool.inputSchema})))
      .toEqual(tools.tools.map(tool=>({name:tool.name,inputSchema:tool.inputSchema})));
    const scope={projectId:id,taskId:'task',runId:'run',workspaceId:'workspace',role:'Worker',accessMode:'read_only'};
    const {token}=await (await request(daemon,'/api/session-credentials',scope)).json() as {token:string};
    const stdio=new Client({name:'vane-bridge-acceptance',version:'1.0.0'});clients.push(stdio);
    const bridge=new StdioClientTransport({command:process.execPath,args:['--import','tsx',join(repo,'apps/daemon/src/bridge.ts')],cwd:repo,
      env:{...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined)),VANE_DATA_DIR:f.dataDir,VANE_SESSION_TOKEN:token},stderr:'pipe'});
    let logs='';bridge.stderr?.on('data',chunk=>{logs+=String(chunk);});await stdio.connect(bridge);
    expect((await stdio.listTools()).tools.map(tool=>tool.name)).toEqual(tools.tools.map(tool=>tool.name));
    expect((await stdio.callTool({name:'search_knowledge',arguments:{projectId:id,query:'safe'}})).isError).not.toBe(true);
    expect((await stdio.callTool({name:'search_knowledge',arguments:{projectId:'other',query:'safe'}})).isError).toBe(true);
    expect(logs.includes(token)).toBe(false);expect(logs.includes(daemon.token)).toBe(false);
  }finally{for(const client of clients)await client.close();if(daemon)await stop(daemon);await f.cleanup();}
});

test('context previews stabilize Tier 0–1, budget Tier 2, and recheck pinned knowledge and declared facts',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const preview=async(input:unknown)=>{const response=await request(daemon!,`/api/projects/${id}/context`,input);expect(response.status,response.ok?'':await response.clone().text()).toBe(200);return response.json() as Promise<ContextPreview>;};
    const first=await preview({goal:'First goal',query:'safe'}),second=await preview({goal:'Another goal',query:'safe',handoff:{verified:'checked',unresolved:'open',next:'continue'}});
    expect(first.tiers.slice(0,2).map(t=>t.text)).toEqual(second.tiers.slice(0,2).map(t=>t.text));expect(first.stableSha256).toBe(second.stableSha256);expect(first.vaneSha256).not.toBe(second.vaneSha256);
    const handoff=JSON.parse(second.tiers[3]!.text) as {handoff:{source:string;verification:string;reportedVerified:string}};
    expect(handoff.handoff).toMatchObject({source:'caller_reported',verification:'unverified',reportedVerified:'checked'});
    expect(first.entries.find(entry=>entry.key?.[1]==='rule')?.selected).toBe(true);expect(first.anchorIndex[0]).toMatchObject({path:'code.txt',lines:[2,2],state:'fresh'});
    expect(first.facts.length).toBeGreaterThan(0);expect(first.facts.every(fact=>fact.level==='declared')).toBe(true);expect(existsSync(join(f.cwd,'executed'))).toBe(false);
    writeFileSync(join(f.pack,'rule.md'),f.rule().replaceAll('\n','\r\n'));
    expect((await preview({goal:'LF equivalent',query:'safe'})).stableSha256).toBe(first.stableSha256);
    const bounded=await preview({tier2Bytes:128,mute:[['project','rule']]});expect(bounded.tiers[2]!.bytes).toBeLessThanOrEqual(128);
    expect(bounded.entries.find(entry=>entry.key?.[1]==='rule')).toMatchObject({selected:false,reasons:expect.arrayContaining(['selection:muted'])});
    writeFileSync(join(f.cwd,'code.txt'),'before\nchanged\nafter');
    const changed=await preview({pin:[['project','rule']]});expect(changed.entries.find(entry=>entry.key?.[1]==='rule')).toMatchObject({selected:false,reasons:expect.arrayContaining(['freshness:stale'])});
    writeFileSync(join(f.cwd,'package.json'),'{"scripts":{"test":"vitest changed-target"}}');const facts=await preview({});
    expect(facts.facts.find(fact=>fact.id==='package.json#scripts.test')?.value).toBe('vitest changed-target');expect(facts.visibility.cacheReadTokens).toBe(null);
    expect(facts.runEvidenceContract.executionGrading).toBe('declared_observed_verified');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('queried facts beyond the bounded inventory remain visible, budgeted and rechecked',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const scripts=Object.fromEntries(Array.from({length:100},(_,i)=>[`a${String(i).padStart(3,'0')}`,'echo ordinary']));
    scripts['z-target']='echo unique-last-declaration';
    writeFileSync(join(f.cwd,'package.json'),JSON.stringify({scripts}));
    daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const preview=async(input:unknown)=>{const response=await request(daemon!,`/api/projects/${id}/context`,input);expect(response.status).toBe(200);return response.json() as Promise<ContextPreview>;};
    const baseline=await preview({}),matching=await preview({query:'z-target'});
    expect(matching.stableSha256).toBe(baseline.stableSha256);
    expect(matching.facts.filter(fact=>fact.id==='package.json#scripts.z-target')).toHaveLength(1);
    expect(matching.entries.find(entry=>entry.id==='fact:package.json#scripts.z-target')).toMatchObject({selected:true,tier:2,level:'declared'});
    expect(matching.tiers[2]!.text).toContain('echo unique-last-declaration');
    const bounded=await preview({query:'z-target',tier2Bytes:128});
    expect(bounded.entries.find(entry=>entry.id==='fact:package.json#scripts.z-target')).toMatchObject({selected:false,reasons:['budget:excluded']});
    scripts['z-target']='echo changed-declaration';writeFileSync(join(f.cwd,'package.json'),JSON.stringify({scripts}));
    const changed=await preview({query:'z-target'});
    expect(changed.facts.find(fact=>fact.id==='package.json#scripts.z-target')?.value).toBe('echo changed-declaration');
    expect(changed.tiers[2]!.text).not.toContain('echo unique-last-declaration');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('a scoped preview verifies the bound Task directory instead of the primary project directory',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const cwd=join(f.root,'task-workspace');mkdirSync(cwd);writeFileSync(join(cwd,'code.txt'),'before\nchanged\nafter');
    writeFileSync(join(cwd,'package.json'),'{"scripts":{"test":"vitest workspace-target"}}');
    const store=new RuntimeStore(join(f.dataDir,'workspace.db'));
    store.putTask({id:'replica-task',projectId:'existing',kind:'general',cwd});
    store.putRun({id:'replica-run',taskId:'replica-task',runnerId:'runner',status:'completed',holdsSlot:false,
      identity:{workspaceId:'replica',ownerIncarnation:'owner',runId:'replica-run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1}});store.close();
    daemon=await launch(f.dataDir);
    expect((await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'project',directory:f.pack,anchorDirectory:f.cwd}]})).status).toBe(400);
    await openProject(daemon,f);
    const scope={projectId:'existing',taskId:'replica-task',runId:'replica-run',workspaceId:'replica',role:'Worker',accessMode:'read_only'};
    const {token}=await (await request(daemon,'/api/session-credentials',scope)).json() as {token:string};
    const response=await request(daemon,'/api/projects/existing/context',{pin:[['project','rule']]},token);expect(response.status).toBe(200);
    const preview=await response.json() as ContextPreview;expect(preview.actual.cwd).toBe(cwd);expect(preview.actual.workspaceId).toBe('replica');
    expect(preview.entries.find(entry=>entry.key?.[1]==='rule')).toMatchObject({selected:false,reasons:expect.arrayContaining(['freshness:stale'])});
    expect(preview.facts.find(fact=>fact.id==='package.json#scripts.test')?.value).toBe('vitest workspace-target');
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('stable core beyond the bounded inventory stays in Tier 2 when discovered by a query',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    for(let i=0;i<101;i++)writeFileSync(join(f.pack,`a${String(i).padStart(3,'0')}.md`),f.rule('L2',`Rule ${i} ${i===100?'special-last-rule':'core rule'}`));
    daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const preview=async(query:string)=>{const response=await request(daemon!,`/api/projects/${id}/context`,{query});expect(response.status).toBe(200);return response.json() as Promise<ContextPreview>;};
    const first=await preview('special-last-rule'),second=await preview('core rule');
    expect(first.tiers.slice(0,2).map(tier=>tier.text)).toEqual(second.tiers.slice(0,2).map(tier=>tier.text));
    expect(first.entries.find(entry=>entry.key?.[1]==='a100')).toMatchObject({tier:2,selected:true});
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('stable core sorts raw layer, pack and concept IDs including prefix punctuation',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);
    expect((await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'a',directory:f.pack},{packId:'a!',directory:f.pack}]})).status).toBe(201);
    const preview=await (await request(daemon,'/api/projects/existing/context',{})).json() as ContextPreview;
    expect(preview.entries.filter(entry=>entry.tier===1&&entry.selected).map(entry=>entry.key?.[0])).toEqual(['a','a!']);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('L3 snapshot changes require management confirmation and survive daemon restart',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    writeFileSync(join(f.pack,'rule.md'),f.rule('L3'));daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const search=async()=>((await (await request(daemon!,`/api/projects/${id}/search?query=safe&mode=inspect`)).json()) as {hits:{exclusionReasons:string[]}[]});
    expect((await search()).hits[0]?.exclusionReasons).toContain('mount:L3-unconfirmed');
    const mounts=await (await request(daemon,`/api/projects/${id}/mounts`)).json() as {snapshot:{packId:string;sha256:string}}[];
    expect((await request(daemon,`/api/projects/${id}/mounts`,mounts[0]!.snapshot)).status).toBe(400);
    const {packId,sha256}=mounts[0]!.snapshot;expect((await request(daemon,`/api/projects/${id}/mounts`,{packId,sha256})).status).toBe(200);
    expect((await search()).hits[0]?.exclusionReasons).toEqual([]);
    await stop(daemon);daemon=await launch(f.dataDir);expect((await search()).hits[0]?.exclusionReasons).toEqual([]);
    writeFileSync(join(f.pack,'rule.md'),f.rule('L3','Changed safe rule'));
    expect((await search()).hits[0]?.exclusionReasons).toContain('mount:L3-unconfirmed');
    expect((await request(daemon,`/api/projects/${id}/mounts`,{packId,sha256})).status).toBe(400);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

test('explicit shared source bindings admit only L3 knowledge and are checked again on lookup',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    const anchorDirectory=join(f.root,'shared-source');mkdirSync(anchorDirectory);writeFileSync(join(anchorDirectory,'code.txt'),'before\nhello\nafter');
    writeFileSync(join(f.cwd,'code.txt'),'before\nchanged\nafter');writeFileSync(join(f.pack,'rule.md'),f.rule('L3'));
    daemon=await launch(f.dataDir);
    const opened=await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'shared',directory:f.pack,sourceBinding:'shared',anchorDirectory}]});expect(opened.status).toBe(201);
    const mounts=await (await request(daemon,'/api/projects/existing/mounts')).json() as {snapshot:{packId:string;sha256:string}}[];
    const {packId,sha256}=mounts[0]!.snapshot;expect((await request(daemon,'/api/projects/existing/mounts',{packId,sha256})).status).toBe(200);
    const search=await (await request(daemon,'/api/projects/existing/search?query=safe')).json() as {hits:{freshness:{state:string}}[]};
    expect(search.hits.map(hit=>hit.freshness.state)).toEqual(['fresh']);
    writeFileSync(join(f.pack,'rule.md'),f.rule('L2'));
    expect((await request(daemon,'/api/projects/existing/search?query=safe')).status).toBe(400);
    expect((await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'shared',directory:f.pack,sourceBinding:'shared',anchorDirectory}]})).status).toBe(400);
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});

const browserChannel=process.env.VANE_UI_BROWSER ?? (process.platform==='win32'&&existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')?'msedge':undefined);
test.skipIf(!browserChannel&&!existsSync(chromium.executablePath()))('knowledge search applies UI scope and rechecks source freshness',async()=>{
  const f=fixture();let daemon:Started|undefined,browser:Browser|undefined;
  try{
    mkdirSync(join(f.cwd,'packages','db'),{recursive:true});
    writeFileSync(join(f.cwd,'packages','db','source & one.cjs'),'module.exports=42;');
    daemon=await launch(f.dataDir,30000,true);
    const projectId=await openProject(daemon,f),identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const selectors=['packages/db/**','node:test','E_DATABASE_LOCKED'];
    for(const [index,selector] of selectors.entries()){
      const content=f.rule('L2',`Search advice ${selector}`).replace('type: Rule','type: pitfall').replace('layer: L2',`layer: L2\n  applies_to: ["${selector}"]`);
      const response=await request(daemon,`/api/projects/${projectId}/proposals`,{taskId:'task',identity,packId:'project',path:`search-${index}.md`,content,appliesTo:[selector],evidence:['Reviewed scoped source']});
      expect(response.status).toBe(201);
      const proposal=await response.json() as {id:string;artifactDigest:string;targetDigest:string};
      expect(await(await request(daemon,`/api/proposals/${proposal.id}/approve`,{identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId:`search-${index}`})).json()).toMatchObject({status:'effective'});
    }
    browser=await chromium.launch({headless:true,...(browserChannel?{channel:browserChannel}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(3000);
    await page.goto(daemon.origin);await page.getByLabel('Local management credential').fill(daemon.token);
    await page.getByRole('button',{name:'Connect',exact:true}).click();await page.getByRole('button',{name:'Existing project',exact:true}).click();
    await page.getByLabel('Search project knowledge').fill('Search advice');
    const search=async()=>{
      const pending=page.waitForResponse(r=>r.url().includes('/search?'));
      await page.getByRole('button',{name:'Search',exact:true}).click();
      const response=await pending;expect(response.status()).toBe(200);
      return {url:new URL(response.url()),result:await response.json() as {hits:{document:{key:string[]};freshness:{state:string}}[]}};
    };
    expect((await search()).result.hits).toHaveLength(0);
    await page.getByLabel('Knowledge paths (one per line)',{exact:true}).fill('  packages/db/source & one.cjs  \n\n code.txt ');
    await page.getByLabel('Knowledge tools (one per line)',{exact:true}).fill(' node:test \n node:assert/strict ');
    await page.getByLabel('Knowledge error',{exact:true}).fill(' E_DATABASE_LOCKED ');
    for(const mode of ['default','inspect']){
      await page.getByLabel('Knowledge search mode',{exact:true}).selectOption(mode);
      const {url,result}=await search();expect(url.searchParams.get('mode')).toBe(mode);
      expect(url.searchParams.getAll('paths')).toEqual(['packages/db/source & one.cjs','code.txt']);
      expect(url.searchParams.getAll('tools')).toEqual(['node:test','node:assert/strict']);expect(url.searchParams.get('error')).toBe('E_DATABASE_LOCKED');
      for(let index=0;index<selectors.length;index++)expect(result.hits.find(hit=>hit.document.key[1]===`search-${index}`)?.freshness.state).toBe('fresh');
    }
    writeFileSync(join(f.cwd,'packages','db','new.cjs'),'module.exports=43;');
    await page.getByLabel('Knowledge search mode',{exact:true}).selectOption('default');expect((await search()).result.hits).toHaveLength(0);
    await page.getByLabel('Knowledge search mode',{exact:true}).selectOption('inspect');
    expect((await search()).result.hits.every(hit=>hit.freshness.state==='stale')).toBe(true);
  }finally{await browser?.close();if(daemon)await stop(daemon);await f.cleanup();}
});
test('task trigger metadata records only recognized bounded source descriptors',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try{
    daemon=await launch(f.dataDir);
    for(const triggerMeta of [{source:'automatic-rule'},{source:'manual',rule:{execute:'anything'}},{unrestricted:['payload']}]){
      expect((await request(daemon,'/api/tasks',{projectId:'existing',runnerId:'runner',goal:'Metadata only',triggerMeta})).status).toBe(400);
    }
    for(const source of ['manual','runbook','cron','hook']){
      const response=await request(daemon,'/api/tasks',{projectId:'existing',runnerId:'runner',goal:'Metadata only',triggerMeta:{source}});
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({trigger_meta_json:{source}});
    }
  }finally{if(daemon)await stop(daemon);await f.cleanup();}
});
test.skipIf(!browserChannel&&!existsSync(chromium.executablePath())).each(['scope','search','preempt'] as const)('workbench exposes %s through actual daemon requests',async kind=>{
  const f=fixture();let daemon:Started|undefined,browser:Browser|undefined;
  try{
    daemon=await launch(f.dataDir,30000,true);browser=await chromium.launch({headless:true,...(browserChannel?{channel:browserChannel}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(3000);
    await page.goto(daemon.origin);await page.getByLabel('Local management credential').fill(daemon.token);await page.getByRole('button',{name:'Connect',exact:true}).click();
    await page.getByRole('button',{name:'Existing project',exact:true}).click();
    if(kind==='scope'){
      await page.getByLabel('Context paths (one per line)',{exact:true}).fill('code.txt\npackages/db/source.cjs');
      await page.getByLabel('Context tools (one per line)',{exact:true}).fill('node:test');
      await page.getByLabel('Context error',{exact:true}).fill('E_DATABASE_LOCKED');
      await page.getByLabel('Task goal',{exact:true}).fill('Preview scoped advice');
      const previewRequest=page.waitForRequest(r=>r.url().endsWith('/context')&&r.method()==='POST');
      await page.getByRole('button',{name:'Preview context',exact:true}).click();
      const scope={paths:['code.txt','packages/db/source.cjs'],tools:['node:test'],error:'E_DATABASE_LOCKED'};
      expect((await previewRequest).postDataJSON()).toMatchObject({scope});
      await page.getByLabel('Dispatch goal',{exact:true}).fill('Dispatch scoped advice');
      const taskRequest=page.waitForRequest(r=>r.url().endsWith('/api/tasks')&&r.method()==='POST');
      await page.getByRole('button',{name:'Create read-only task',exact:true}).click();
      expect((await taskRequest).postDataJSON()).toMatchObject({knowledge:{scope}});
    }else if(kind==='search'){
      const mode=page.getByLabel('Knowledge search mode',{exact:true});expect(await mode.inputValue()).toBe('default');
      for(const selection of ['default','inspect']){
        await mode.selectOption(selection);await page.getByLabel('Search project knowledge').fill('safe');
        const searchRequest=page.waitForRequest(r=>r.url().includes('/search?'));
        await page.getByRole('button',{name:'Search',exact:true}).click();
        expect(new URL((await searchRequest).url()).searchParams.get('mode')).toBe(selection);
      }
    }else{
      await page.getByLabel('Dispatch mode',{exact:true}).selectOption('preempt');
      await page.getByLabel('Dispatch goal',{exact:true}).fill('Cancelable preempt');
      const response=page.waitForResponse(r=>r.url().endsWith('/api/tasks')&&r.request().method()==='POST');
      await page.getByRole('button',{name:'Create read-only task',exact:true}).click();
      const task=await(await response).json() as {id:string;dispatch:{dueAt:number}};
      expect(task.dispatch.dueAt-Date.now()).toBeGreaterThan(3000);
      await page.locator('li').filter({hasText:'Cancelable preempt'}).getByRole('button',{name:'Cancel dispatch',exact:true}).click();
      expect(await(await request(daemon,`/api/tasks/${task.id}`)).json()).toMatchObject({state:'canceled'});
    }
  }finally{await browser?.close();if(daemon)await stop(daemon);await f.cleanup();}
});
test.skipIf(!browserChannel&&!existsSync(chromium.executablePath()))('shared four-panel workbench opens, searches and previews through the real daemon',async()=>{
  const f=fixture();let daemon:Started|undefined,browser:Browser|undefined;
  try {
    const registryStore=new RuntimeStore(join(f.dataDir,'workspace.db'));
    new RunnerRegistry(registryStore).create({id:'alternate',name:'Alternate Replay',driverType:'replay',contextPolicy:{contextWindowTokens:1000}});registryStore.close();
    daemon=await launch(f.dataDir,30000,true);browser=await chromium.launch({headless:true,...(browserChannel?{channel:browserChannel}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:1100}});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(daemon.origin);await page.getByLabel('Local management credential').fill(daemon.token);await page.getByRole('button',{name:'Connect',exact:true}).click();
    await page.getByRole('heading',{name:'Projects',exact:true}).waitFor();
    for(const name of ['Environment & preflight','Knowledge','Context Pill'])await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByLabel('Project directory',{exact:true}).fill(f.cwd);await page.getByLabel('Knowledge pack directory',{exact:true}).fill(f.pack);
    await page.getByRole('button',{name:'Open project',exact:true}).click();await page.getByRole('button',{name:'Existing project',exact:true,pressed:true}).waitFor();
    await page.getByLabel('Search project knowledge').fill('safe');await page.getByRole('button',{name:'Search',exact:true}).click();await page.getByText('Selected by literal match',{exact:true}).waitFor();
    await page.getByLabel('Dispatch goal').fill('Workbench read-only dispatch');await page.getByRole('button',{name:'Create read-only task',exact:true}).click();
    await page.locator('li').filter({hasText:'Workbench read-only dispatch'}).filter({hasText:'done'}).waitFor();
    const original=(await(await request(daemon,'/api/tasks')).json() as ManagedTask[]).find(task=>task.goal==='Workbench read-only dispatch')!;
    await page.getByLabel('Dispatch goal').fill('Workbench revised dispatch');await page.getByLabel('Acceptance conditions').fill('Check the revised requirement');await page.getByLabel(/^Runner/).selectOption('alternate');
    await page.locator('li').filter({hasText:'Workbench read-only dispatch'}).getByRole('button',{name:'Revise requirements / switch runner',exact:true}).click();
    const revisedRow=page.locator('li').filter({hasText:'Workbench revised dispatch'});
    await revisedRow.getByRole('button',{name:'Dispatch revised task',exact:true}).waitFor({timeout:5000});
    expect(await(await request(daemon,`/api/tasks/${original.id}`)).json()).toMatchObject({state:'queued',requirementRevision:2,runnerId:'alternate'});
    await revisedRow.getByRole('button',{name:'Dispatch revised task',exact:true}).click();await revisedRow.filter({hasText:'done'}).waitFor();
    const revised=await(await request(daemon,`/api/tasks/${original.id}`)).json() as ManagedTask;
    expect(revised.dispatch!.identity.runId).not.toBe(original.dispatch!.identity.runId);expect(revised.dispatch!.identity.requirementRevision).toBe(2);
    const bounded=await(await request(daemon,'/api/tasks',{projectId:'existing',runnerId:'runner',goal:'Workbench budget review',dispatch:true,completionPolicy:'human_review',quotas:{turns:1}})).json() as {id:string};
    const budgetRow=page.locator('li').filter({hasText:'Workbench budget review'});await budgetRow.filter({hasText:'in_review'}).waitFor();
    const boundedView=await(await request(daemon,`/api/tasks/${bounded.id}`)).json() as ManagedTask;
    await request(daemon,`/api/tasks/${bounded.id}/continue`,{identity:boundedView.dispatch!.identity,reason:'Expose exhausted quota'});
    await budgetRow.filter({hasText:'quota_exceeded'}).waitFor();
    await page.getByLabel('New constraints or reason to continue').fill('Approved extra review with changed constraints');
    await budgetRow.getByRole('button',{name:'Grant one more round & minute',exact:true}).click();await budgetRow.filter({hasText:'1/2 turns'}).waitFor();
    expect(await budgetRow.getByRole('button',{name:'Continue with constraints',exact:true}).getAttribute('disabled')).toBeNull();
    await budgetRow.getByRole('button',{name:'Continue with constraints',exact:true}).click();await budgetRow.filter({hasText:'2/2 turns'}).filter({hasText:'in_review'}).waitFor();
    await budgetRow.getByRole('button',{name:'Grant one more round & minute',exact:true}).click();await budgetRow.filter({hasText:'2/3 turns'}).waitFor();
    await page.getByLabel('Record a requested change as an L1 note').click();await budgetRow.getByRole('button',{name:'Request changes',exact:true}).click();
    await budgetRow.getByRole('button',{name:'Dispatch revised task',exact:true}).waitFor();
    expect(await(await request(daemon,`/api/tasks/${bounded.id}`)).json()).toMatchObject({state:'queued',requirementRevision:2});
    await budgetRow.getByRole('button',{name:'Dispatch revised task',exact:true}).click();await budgetRow.filter({hasText:'3/3 turns'}).filter({hasText:'in_review'}).waitFor();
    const identity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};
    const proposalResponse=await request(daemon,`/api/projects/existing/proposals`,{taskId:'task',identity,packId:'project',path:'rule.md',
      content:f.rule('L2','Workbench approved card'),appliesTo:['code.txt'],evidence:['Reviewed source anchor']});expect(proposalResponse.status).toBe(201);
    await page.getByRole('button',{name:'Refresh proposals',exact:true}).click();
    await page.getByRole('region',{name:'Knowledge approval Diff'}).locator('.cm-changedLine').first().waitFor();
    expect(await page.getByRole('region',{name:'Knowledge approval Diff'}).locator('[contenteditable="true"]').count()).toBe(0);
    await page.getByRole('button',{name:'Approve exact Diff',exact:true}).click();
    await page.locator('article').filter({hasText:'effective'}).waitFor();expect(readFileSync(join(f.pack,'rule.md'),'utf8')).toBe(f.rule('L2','Workbench approved card'));
    await page.getByLabel('Task goal').fill('Verify shared workbench');await page.getByLabel('Module / knowledge query').fill('safe');await page.getByRole('button',{name:'Preview context',exact:true}).click();
    await page.getByRole('button',{name:'Mute',exact:true}).waitFor();await page.getByRole('button',{name:'Mute',exact:true}).click();await page.locator('li small').filter({hasText:'selection:muted'}).waitFor();
    await page.getByRole('button',{name:'Focus Context',exact:true}).click();await page.getByRole('button',{name:'Restore four panels',exact:true}).click();
    expect(await page.getByRole('heading').count()).toBe(4);expect(errors).toEqual([]);expect(existsSync(join(f.cwd,'executed'))).toBe(false);
    expect(new URL(page.url()).search).toBe('');expect(await page.evaluate(()=>localStorage.length)).toBe(0);
    const other=join(f.root,'other-project');mkdirSync(other);
    const second=await(await request(daemon,'/api/projects',{cwd:other})).json() as {project:{id:string}};
    await request(daemon,'/api/tasks',{projectId:second.project.id,runnerId:'runner',goal:'Selected other-project task',dispatch:false});
    await page.getByRole('button',{name:'other-project',exact:true}).waitFor();
    let release!:()=>void,taskReady!:()=>void,proposalReady!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;}),taskCaptured=new Promise<void>(resolve=>{taskReady=resolve;}),proposalCaptured=new Promise<void>(resolve=>{proposalReady=resolve;});
    await page.route('**/api/tasks',async route=>{if(route.request().method()!=='POST')return route.continue();
      const response=await route.fetch();taskReady();await gate;await route.fulfill({response});});
    await page.route('**/api/projects/existing/proposals',async route=>{const response=await route.fetch();proposalReady();await gate;await route.fulfill({response});});
    await page.getByLabel('Dispatch goal').fill('Old project late task');await page.getByRole('button',{name:'Create read-only task',exact:true}).click();
    await page.getByRole('button',{name:'Refresh proposals',exact:true}).click();await Promise.all([taskCaptured,proposalCaptured]);
    await page.getByRole('button',{name:'other-project',exact:true}).click();
    await page.locator('li').filter({hasText:'Selected other-project task'}).waitFor();
    const delivered=page.waitForResponse(response=>response.url().endsWith('/api/tasks')&&response.request().method()==='POST');
    release();await delivered;await delay(150);
    expect(await page.getByRole('button',{name:'other-project',exact:true,pressed:true}).count()).toBe(1);
    expect(await page.locator('li').filter({hasText:'Old project late task'}).count()).toBe(0);
    expect(await page.locator('li').filter({hasText:'Selected other-project task'}).count()).toBe(1);
    expect(await page.locator('article').count()).toBe(0);expect(errors).toEqual([]);
  }finally{await browser?.close();if(daemon)await stop(daemon);await f.cleanup();}
});
