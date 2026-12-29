import { test, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { NativeRuntimePlatform, OwnedExecutionController } from '../src/runtime/platform.js';
import { ReplayDriver } from '../src/driver/replay.js';
import type { ExecutionIdentity } from '../src/driver/contracts.js';

const supported = process.platform === 'win32' || process.platform === 'darwin';
const binary = resolve('target/debug', process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp');
const identity: ExecutionIdentity = { workspaceId: 'workspace', ownerIncarnation: 'owner', runId: 'run', runEpoch: 1, expectedTurnId: 'turn', requirementRevision: 1 };
async function fixture() { const parent=resolve('target/issue-27/ts-fixtures');await mkdir(parent,{recursive:true});return mkdtemp(join(parent,'runtime-')); }
async function barrier(path:string) { const end=Date.now()+5000;while(true) {try {await access(path);return;}catch {if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}} }

test.skipIf(!supported)('public native port records ownership before release and rejects production code-write', async () => {
  const port=new NativeRuntimePlatform(binary);const root=await fixture();
  const request={operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,
    recordPath:join(root,'owner.json'),command:process.execPath,args:['-e',"require('node:fs').writeFileSync('ran','yes');setInterval(()=>{},1000)"],cwd:root,mode:'cooperative' as const,purpose:'engineering' as const};
  await expect(port.start({...request,purpose:'code_write'})).rejects.toThrow('CODE_WRITE_DISABLED');
  const owned=await port.start(request);
  try {
    expect(JSON.parse(await readFile(request.recordPath,'utf8'))).toMatchObject({phase:'starting',workspaceId:identity.workspaceId,ownerIncarnation:identity.ownerIncarnation});
    await expect(access(join(root,'ran'))).rejects.toThrow();
    await owned.release();await barrier(join(root,'ran'));
    expect(await owned.stop({graceMs:0,deadlineMs:2000})).toMatchObject({writerStopped:true,takeoverAllowed:false,codeWriteAuthorized:false});
  } finally { await owned.close(); }
});

test.skipIf(!supported)('public AgentDriver stop fences dispatch and late receipts before physical exit', async () => {
  const port=new NativeRuntimePlatform(binary);const root=await fixture();
  const runtime=await port.start({operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,
    recordPath:join(root,'owner.json'),command:process.execPath,args:['-e',"require('node:fs').writeFileSync('ran','yes');setInterval(()=>{},1000)"],cwd:root,mode:'cooperative',purpose:'engineering'});
  const driver=new ReplayDriver([{type:'permission_requested',request:{requestId:'wait',description:'fixture barrier'}},{type:'write_receipt',operationId:'late',path:'file'}]);
  const session=await driver.startSession({taskId:'task',runnerId:'runner',cwd:root});
  const turn=await driver.startTurn(session,{identity,prompt:'fixture',onPermission:()=>new Promise(()=>{})});
  const audited:unknown[]=[];const controller=new OwnedExecutionController(driver,turn,runtime,event=>audited.push(event));
  try {
    await runtime.release();await barrier(join(root,'ran'));
    const stream=turn.events[Symbol.asyncIterator]();await stream.next();await stream.next();
    await expect(controller.stop({...identity,runEpoch:0},{graceMs:10,deadlineMs:2000})).rejects.toThrow('stale_identity');
    expect(controller.canDispatch(identity)).toBe(true);
    const stopped=controller.stop(identity,{graceMs:10,deadlineMs:2000});
    expect(controller.canDispatch(identity)).toBe(false);
    expect(controller.accept({type:'write_receipt',operationId:'late',path:'file',identity,sessionId:session.sessionId,sequence:3})).toBe(false);
    expect(audited).toHaveLength(1);
    expect(await stopped).toMatchObject({writerStopped:true,takeoverAllowed:false});
    expect((await stream.next()).value).toMatchObject({type:'turn_completed',status:'interrupted'});
  } finally {await runtime.close();await driver.closeSession(session);}
});
