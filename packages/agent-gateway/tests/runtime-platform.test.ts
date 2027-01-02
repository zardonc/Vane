import { test, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NativeRuntimePlatform, OwnedExecutionController } from '../src/runtime/platform.js';
import { CodexAppServerDriver } from '../src/drivers/codex/index.js';
import { StdioTransport } from '../src/drivers/stdio/transport.js';
import type { ExecutionIdentity, TurnHandle } from '../src/driver/contracts.js';

const supported=process.platform==='win32'||process.platform==='darwin';
const binary=resolve('target/debug',process.platform==='win32'?'vane-mcp.exe':'vane-mcp');
const identity:ExecutionIdentity={workspaceId:'workspace',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1};

test.skipIf(!supported)('owned stdio retries a conflicting native stop without discarding its live owner', async () => {
  const root = await fixture(), platform = new NativeRuntimePlatform(binary);
  const args = ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)'];
  const transport = new StdioTransport({ command: process.execPath, args, owned: { platform, request: {
    operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:identity,
    recordPath:join(root,'owner.json'),command:process.execPath,args,cwd:root,mode:'cooperative',purpose:'engineering',
  } } }, root);
  const reader = transport.stream.readable.getReader();
  try {
    expect((await reader.read()).value).toMatchObject({ method: 'ready' });
    const runtime = transport.ownedRuntime!;
    const pending = runtime.inspect();
    await expect(transport.close()).rejects.toThrow('NATIVE_OPERATION_ACTIVE');
    await pending;
    expect((await runtime.inspect()).phase).toBe('running');
    expect(runtime.current.phase).toBe('unknown');
    await expect(transport.send({ method: 'must_remain_fenced' })).rejects.toThrow('transport_closed');
    await Promise.all([transport.close(), transport.close()]);
    expect(JSON.parse(await readFile(join(root,'owner.json'),'utf8'))).toMatchObject({ writerStopped: true });
  } finally { await transport.close(); reader.releaseLock(); }
});
async function fixture(){const parent=resolve('target/issue-27/ts-fixtures');await mkdir(parent,{recursive:true});const run=await mkdtemp(join(parent,'runtime-'));const dir=join(run,'workspace');await mkdir(dir);return dir;}
async function barrier(path:string){const end=Date.now()+5000;while(true){try{await access(path);return;}catch{if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}}}
const providerScript=`
const fs=require('node:fs'),net=require('node:net'),readline=require('node:readline');
// The fixture completes its acknowledged protocol interrupt before exiting.
process.on('SIGTERM',()=>{});
const service=net.createServer();service.listen(0,'127.0.0.1',()=>fs.writeFileSync('provider-ready',JSON.stringify({pid:process.pid,port:service.address().port})));
require('node:child_process').spawn(process.execPath,['-e',"const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>require('node:fs').writeFileSync('descendant-ready',JSON.stringify({pid:process.pid,port:s.address().port})))"],{stdio:'ignore',detached:process.platform==='win32'});
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const message=JSON.parse(line);
if(message.method==='initialize')send({id:message.id,result:{}});
if(message.method==='thread/start')send({id:message.id,result:{thread:{id:'fixture-thread'}}});
if(message.method==='turn/start'){send({id:message.id,result:{turn:{id:'fixture-turn'}}});send({method:'item/agentMessage/delta',params:{threadId:'fixture-thread',turnId:'fixture-turn',delta:'actual-provider'}});}
if(message.method==='turn/interrupt'){send({id:message.id,result:{}});setTimeout(()=>{fs.writeFileSync('graceful-finished','yes');process.exit(0)},350);}
});`;
function driverAt(root:string){
  const platform=new NativeRuntimePlatform(binary);
  return new CodexAppServerDriver({command:process.execPath,args:['-e',providerScript],timeoutMs:5000,
    owned:{platform,request:{operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:identity,
      recordPath:join(root,'owner.json'),command:process.execPath,args:['-e',providerScript],cwd:root,mode:'cooperative',purpose:'engineering',cliGitDependencies:{gitAdd:false,gitCommit:false,indexLock:false}}}});
}
async function driverFixture(){
  const root=await fixture();const driver=driverAt(root);
  const session=await driver.startSession({taskId:'task',runnerId:'runner',cwd:root});
  try {
    const turn=await driver.startTurn(session,{identity,prompt:'fixture'});
    const stream=turn.events[Symbol.asyncIterator]();await stream.next();
    expect((await stream.next()).value).toMatchObject({type:'text_delta',text:'actual-provider'});
    await barrier(join(root,'provider-ready'));await barrier(join(root,'descendant-ready'));
    const runtime=driver.ownedRuntimeFor(turn);expect(runtime).toBeDefined();
    return {root,driver,session,turn,stream,runtime:runtime!};
  }catch(error){await driver.closeSession(session);throw error;}
}
function late(turn:TurnHandle){return {type:'write_receipt' as const,operationId:'late',path:'file',identity,sessionId:turn.sessionId,sequence:3};}

test.skipIf(!supported)('a public native-bound Driver rejects a newer execution before sending its turn',async()=>{
  const root=await fixture();const driver=driverAt(root);const session=await driver.startSession({taskId:'task',runnerId:'runner',cwd:root});
  try {
    const result=await driver.startTurn(session,{identity:{...identity,runEpoch:2,expectedTurnId:'next',requirementRevision:2},prompt:'must not dispatch'}).then(()=> 'dispatched', (error:Error)=>error.message);
    expect(result).toBe('OWNED_EXECUTION_BINDING_MISMATCH');
  }finally{await driver.closeSession(session);}
});

test.skipIf(!supported)('public native port records ownership before release and rejects production code-write',async()=>{
  const port=new NativeRuntimePlatform(binary);const root=await fixture();
  const request={operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:identity,
    recordPath:join(root,'owner.json'),command:process.execPath,args:['-e',"require('node:fs').writeFileSync('ran','yes');setInterval(()=>{},1000)"],cwd:root,mode:'cooperative' as const,purpose:'engineering' as const};
  await expect(port.start({...request,purpose:'code_write'} as unknown as Parameters<typeof port.start>[0])).rejects.toThrow('CODE_WRITE_DISABLED');
  const owned=await port.start(request);
  try {
    expect(JSON.parse(await readFile(request.recordPath,'utf8'))).toMatchObject({phase:'starting',workspaceId:identity.workspaceId,ownerIncarnation:identity.ownerIncarnation});
    await expect(access(join(root,'ran'))).rejects.toThrow();
    await owned.release();await barrier(join(root,'ran'));
    expect(await owned.stop({graceMs:0,deadlineMs:2000})).toMatchObject({writerStopped:true,takeoverAllowed:false,codeWriteAuthorized:false});
    expect(await owned.stop({graceMs:0,deadlineMs:2000})).toMatchObject({writerStopped:true,takeoverAllowed:false,codeWriteAuthorized:false});
  }finally{await owned.close();}
});

test.skipIf(!supported)('actual public Codex provider and descendant belong to the native runtime that stops their services',async()=>{
  const f=await driverFixture();
  try {
    const provider=JSON.parse(await readFile(join(f.root,'provider-ready'),'utf8')) as {pid:number;port:number};
    const descendant=JSON.parse(await readFile(join(f.root,'descendant-ready'),'utf8')) as {pid:number;port:number};
    const members=(await f.runtime.inspect()).members!;
    expect(f.runtime.starting).toMatchObject({cliCompatibility:'declared_no_git_metadata_write',gitMetadataReadOnly:false,codeWriteAuthorized:false});
    expect(members.some(member=>member.pid===provider.pid)).toBe(true);
    expect(members.some(member=>member.pid===descendant.pid)).toBe(true);
    expect(members).toContainEqual(f.runtime.starting.process);
    const controller=new OwnedExecutionController(f.driver,f.turn,f.runtime,()=>{});
    expect(await controller.stop(identity,{graceMs:1000,deadlineMs:2000})).toMatchObject({writerStopped:true});
    for(const port of [provider.port,descendant.port])await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
    expect(await readFile(join(f.root,'graceful-finished'),'utf8')).toBe('yes');
    // Owned stdio launches a supervisor as the native root. On macOS that
    // supervisor takes SIGTERM while the provider finishes its RPC interrupt.
    const exit=await f.runtime.inspect();
    if(process.platform==='darwin')expect(exit).toMatchObject({exitCode:null,exitSignal:15});
    else expect(exit.exitCode).not.toBeNull();
  }finally{await f.driver.closeSession(f.session);}
});

test.skipIf(!supported)('public AgentDriver stop fences dispatch and late receipts before physical exit',async()=>{
  const f=await driverFixture();const audited:unknown[]=[];
  const controller=new OwnedExecutionController(f.driver,f.turn,f.runtime,event=>audited.push(event));
  try {
    await expect(controller.stop({...identity,runEpoch:0},{graceMs:10,deadlineMs:2000})).rejects.toThrow('stale_identity');
    expect(controller.canDispatch(identity)).toBe(true);
    const stopped=controller.stop(identity,{graceMs:10,deadlineMs:2000});
    expect(controller.canDispatch(identity)).toBe(false);expect(controller.accept(late(f.turn))).toBe(false);expect(audited).toHaveLength(1);
    expect(await stopped).toMatchObject({writerStopped:true,takeoverAllowed:false});
    expect((await f.stream.next()).value).toMatchObject({type:'turn_completed',status:'interrupted'});
  }finally{await f.driver.closeSession(f.session);}
});

test.skipIf(!supported)('a stop request immediately fences sibling controllers before interrupt acknowledgement',async()=>{
  const f=await driverFixture();let stopping:Promise<unknown>|undefined;
  try {
    const original=new OwnedExecutionController(f.driver,f.turn,f.runtime,()=>{});
    stopping=original.stop(identity,{graceMs:1000,deadlineMs:2000});
    void stopping.catch(()=>{});
    const audited:unknown[]=[];
    const sibling=new OwnedExecutionController(f.driver,f.turn,f.runtime,event=>audited.push(event));
    expect(sibling.canDispatch(identity)).toBe(false);
    expect(sibling.accept(late(f.turn))).toBe(false);expect(audited).toHaveLength(1);
    expect(await stopping).toMatchObject({writerStopped:true});
    expect(sibling.canDispatch(identity)).toBe(false);
  }finally{await stopping?.catch(()=>{});await f.driver.closeSession(f.session);}
});

test.skipIf(!supported)('a pending public inspection cannot restore dispatch after a conflicting stop fails',async()=>{
  const f=await driverFixture();
  try {
    const pending=f.runtime.inspect();
    const stopping=f.runtime.stop({graceMs:0,deadlineMs:2000});
    await expect(stopping).rejects.toThrow('NATIVE_OPERATION_ACTIVE');
    await pending;
    expect(f.runtime.current).toMatchObject({phase:'unknown',writerStopped:false});
    const audited:unknown[]=[];
    const restored=new OwnedExecutionController(f.driver,f.turn,f.runtime,event=>audited.push(event));
    expect(restored.canDispatch(identity)).toBe(false);expect(restored.accept(late(f.turn))).toBe(false);expect(audited).toHaveLength(1);
    await expect(f.runtime.release()).rejects.toThrow('RELEASE_FENCED');
  }finally{await f.driver.closeSession(f.session);}
});

test.skipIf(!supported)('reconstructing a public controller preserves an unknown stop fence and rejects a newer execution',async()=>{
  const f=await driverFixture();const survivor=await driverFixture();
  try {
    await f.runtime.trackService(survivor.runtime.starting.process!);
    const original=new OwnedExecutionController(f.driver,f.turn,f.runtime,()=>{});
    expect(await original.stop(identity,{graceMs:0,deadlineMs:100})).toMatchObject({type:'unknown',writerStopped:false});
    expect((await survivor.runtime.inspect()).members).toContainEqual(survivor.runtime.starting.process);
    const audited:unknown[]=[];const restored=new OwnedExecutionController(f.driver,f.turn,f.runtime,event=>audited.push(event));
    expect(restored.canDispatch(identity)).toBe(false);expect(restored.accept(late(f.turn))).toBe(false);expect(audited).toHaveLength(1);
    expect(()=>new OwnedExecutionController(f.driver,{...f.turn,identity:{...identity,runEpoch:2,expectedTurnId:'next',requirementRevision:2}},f.runtime,()=>{})).toThrow('OWNED_EXECUTION_BINDING_MISMATCH');
    expect(()=>new OwnedExecutionController(f.driver,f.turn,survivor.runtime,()=>{})).toThrow('OWNED_DRIVER_PROCESS_MISMATCH');
  }finally{await survivor.driver.closeSession(survivor.session);await f.driver.closeSession(f.session);}
});

test.skipIf(!supported)('an acknowledged public interrupt preserves time for the actual provider to finish gracefully',async()=>{
  const f=await driverFixture();
  try {
    const controller=new OwnedExecutionController(f.driver,f.turn,f.runtime,()=>{});
    expect(await controller.stop(identity,{graceMs:1000,deadlineMs:2000})).toMatchObject({writerStopped:true});
    expect(await readFile(join(f.root,'graceful-finished'),'utf8')).toBe('yes');
  }finally{await f.driver.closeSession(f.session);}
});
