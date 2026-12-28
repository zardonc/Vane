import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { request as httpRequest } from 'node:http';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { RuntimeStore, RunnerRegistry } from '@vane/orchestrator';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium, type Browser } from 'playwright';
import type { ContextPreview } from './context.js';

const repo=resolve(process.cwd()), binary=join(repo,'target','debug',process.platform==='win32'?'vane-mcp.exe':'vane-mcp');
function fixture(runStatus:'completed'|'running'='completed') {
  const root=mkdtempSync(join(tmpdir(),'vane-daemon-')), dataDir=join(root,'data'), cwd=join(root,'project'),pack=join(root,'pack');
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
  return {root,dataDir,cwd,pack,rule,cleanup:()=>rmSync(root,{recursive:true,force:true})};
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
async function stop(daemon:Started) {
  if(daemon.child.exitCode===null){try{await request(daemon,'/api/shutdown',{});}catch{/* Already stopping. */}}
  const timer=setTimeout(()=>daemon.child.kill(),5000);try{await daemon.exited;}finally{clearTimeout(timer);}
}
async function openProject(daemon:Started,f:ReturnType<typeof fixture>):Promise<string> {
  const response=await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'project',directory:f.pack}]});
  expect(response.status).toBe(201);const value=await response.json() as {project:{id:string}};return value.project.id;
}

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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{socket?.terminate();if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{unsubscribe?.();if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
});

test('standard MCP HTTP and stdio clients use current schemas and deny cross-project tools',async()=>{
  const f=fixture();let daemon:Started|undefined;const clients:Client[]=[];
  try {
    daemon=await launch(f.dataDir);const id=await openProject(daemon,f);
    const http=new Client({name:'vane-acceptance',version:'1.0.0'});clients.push(http);
    await http.connect(new StreamableHTTPClientTransport(new URL(daemon.origin+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${daemon.token}`}}}));
    const tools=await http.listTools();expect(tools.tools.map(tool=>tool.name)).toEqual(['lookup_facts','preview_context','search_knowledge']);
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
  }finally{for(const client of clients)await client.close();if(daemon)await stop(daemon);f.cleanup();}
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
    expect(facts.runEvidenceContract.executionGrading).toBe('pending R06');
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
});

test('stable core sorts raw layer, pack and concept IDs including prefix punctuation',async()=>{
  const f=fixture();let daemon:Started|undefined;
  try {
    daemon=await launch(f.dataDir);
    expect((await request(daemon,'/api/projects',{cwd:f.cwd,packs:[{packId:'a',directory:f.pack},{packId:'a!',directory:f.pack}]})).status).toBe(201);
    const preview=await (await request(daemon,'/api/projects/existing/context',{})).json() as ContextPreview;
    expect(preview.entries.filter(entry=>entry.tier===1&&entry.selected).map(entry=>entry.key?.[0])).toEqual(['a','a!']);
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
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
  }finally{if(daemon)await stop(daemon);f.cleanup();}
});

const browserChannel=process.env.VANE_UI_BROWSER ?? (process.platform==='win32'&&existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')?'msedge':undefined);
test.skipIf(!browserChannel&&!existsSync(chromium.executablePath()))('shared four-panel workbench opens, searches and previews through the real daemon',async()=>{
  const f=fixture();let daemon:Started|undefined,browser:Browser|undefined;
  try {
    daemon=await launch(f.dataDir,30000,true);browser=await chromium.launch({headless:true,...(browserChannel?{channel:browserChannel}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:1100}});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(daemon.origin);await page.getByLabel('Local management credential').fill(daemon.token);await page.getByRole('button',{name:'Connect',exact:true}).click();
    await page.getByRole('heading',{name:'Projects',exact:true}).waitFor();
    for(const name of ['Environment & preflight','Knowledge','Context Pill'])await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByLabel('Project directory',{exact:true}).fill(f.cwd);await page.getByLabel('Knowledge pack directory',{exact:true}).fill(f.pack);
    await page.getByRole('button',{name:'Open project',exact:true}).click();await page.getByRole('button',{name:'Existing project',exact:true,pressed:true}).waitFor();
    await page.getByLabel('Search project knowledge').fill('safe');await page.getByRole('button',{name:'Search',exact:true}).click();await page.getByText('Selected by literal match',{exact:true}).waitFor();
    await page.getByLabel('Task goal').fill('Verify shared workbench');await page.getByLabel('Module / knowledge query').fill('safe');await page.getByRole('button',{name:'Preview context',exact:true}).click();
    await page.getByRole('button',{name:'Mute',exact:true}).waitFor();await page.getByRole('button',{name:'Mute',exact:true}).click();await page.locator('li small').filter({hasText:'selection:muted'}).waitFor();
    await page.getByRole('button',{name:'Focus Context',exact:true}).click();await page.getByRole('button',{name:'Restore four panels',exact:true}).click();
    expect(await page.getByRole('heading').count()).toBe(4);expect(errors).toEqual([]);expect(existsSync(join(f.cwd,'executed'))).toBe(false);
    expect(new URL(page.url()).search).toBe('');expect(await page.evaluate(()=>localStorage.length)).toBe(0);
  }finally{await browser?.close();if(daemon)await stop(daemon);f.cleanup();}
});
