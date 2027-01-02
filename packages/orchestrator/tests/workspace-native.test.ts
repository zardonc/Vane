import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { acquireEntityLock, NativeRuntimePlatform } from '@vane/agent-gateway';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService, type WorkspaceOptions } from '../src/workspace/service.js';
import type { WorkspaceRecord } from '../src/workspace/types.js';

const binary=resolve('target/debug',process.platform==='win32'?'vane-mcp.exe':'vane-mcp');
const binarySha=createHash('sha256').update(readFileSync(binary)).digest('hex');
const implementationVersion=`27dab329945c12fe8cea0f148aad70c079a1183ee2dcc0c94ee82e578181aeb7:${binarySha}`;
function fixture(){
  const parent=resolve('target/issue-28/native-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');
  writeFileSync(join(source,'code.txt'),'baseline\n');git('add','.');git('commit','-m','baseline');const sha=git('rev-parse','HEAD');
  const stores=[new RuntimeStore(join(root,'a','runtime.db')),new RuntimeStore(join(root,'b','runtime.db'))];
  for(const store of stores){store.putProject({id:'p',name:'project',cwd:source});store.putTask({id:'t',projectId:'p',kind:'general',cwd:source});}
  const request={taskId:'t',workspaceId:'w1',operationId:'op1',sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'.vane-wt')};
  const locks={acquire:(path:string,signal?:AbortSignal)=>acquireEntityLock(binary,path,signal)};
  return {root,source,stores,request,locks,git,close(){for(const store of stores)store.close();}};
}
async function barrier(path:string){const deadline=Date.now()+5000;while(!existsSync(path)){if(Date.now()>=deadline)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}}

test.skipIf(process.platform!=='win32')('W02 separate DataDirs keep a permanent native reservation and permit a different workspace',async()=>{
  const f=fixture(),a=new WorkspaceService(f.stores[0]!,{locks:f.locks}),b=new WorkspaceService(f.stores[1]!,{locks:f.locks});
  try{
    const workspace=await a.prepare(f.request);const reservation=readFileSync(workspace.reservationPath);
    await expect(b.prepare(f.request)).rejects.toThrow(/WORKSPACE_LOCK_(deadline|TIMEOUT)/);
    expect(b.get('w1')?.phase).toBe('intent');expect(a.get('w1')?.phase).toBe('ready');
    const second=await b.prepare({...f.request,workspaceId:'w2',operationId:'op2'});expect(second.phase).toBe('ready');expect(second.cwd).not.toBe(workspace.cwd);
    await a.close();expect(existsSync(workspace.reservationPath)).toBe(true);expect(readFileSync(workspace.reservationPath)).toEqual(reservation);
    // A different ledger has no original owner authority even after the OS lock is released.
    await expect(b.reconcile('w1')).rejects.toThrow('WORKSPACE_STALE_OWNER');
  }finally{await a.close();await b.close();f.close();}
});

function authorized(f:ReturnType<typeof fixture>,args:readonly string[]):WorkspaceOptions{
  if(process.env.VANE_TEST_NATIVE_SHA256)expect(binarySha).toBe(process.env.VANE_TEST_NATIVE_SHA256);
  return {locks:f.locks,runtime:new NativeRuntimePlatform(binary,[f.request.controlRoot]),authorizeSetup:async setup=>({
    platform:'win32',implementationVersion,evidenceId:'P1R-15-current-native-mechanism-tests',controlledStart:true,ownership:true,physicalStop:true,
    approvalId:'authorized-engineering-fixture',command:process.execPath,args,...(setup.idempotencyKey?{idempotencyKey:setup.idempotencyKey}:{})})};
}
function setup(args:readonly string[]){return {command:process.execPath,args,approvalId:'authorized-engineering-fixture',evidenceId:'P1R-15-current-native-mechanism-tests',implementationVersion,
  identity:{workspaceId:'w1',ownerIncarnation:'fixture-owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};}

test.skipIf(process.platform!=='win32')('W12 authorized real Setup reaches ready only after native whole-tree physical stop',async()=>{
  const f=fixture(),args=['-e',"require('fs').writeFileSync('setup-result',process.env.VANE_WORKSPACE_DB);process.exit(0)"];
  const service=new WorkspaceService(f.stores[0]!,authorized(f,args));
  try{const record=await service.prepare({...f.request,setup:setup(args)});
    expect(record.phase).toBe('ready');expect(record.setupStatus).toBe('succeeded');expect(record.payload.setupEvidence?.writerStopped).toBe(true);
    expect(readFileSync(join(record.cwd,'setup-result'),'utf8')).toBe(join(record.cwd,'.vane-data','workspace.db'));
    expect(existsSync(join(f.source,'setup-result'))).toBe(false);
  }finally{await service.close();f.close();}
});

test.skipIf(process.platform!=='win32')('W12 cancellation after a real Setup descendant barrier preserves files and confirms all birth identities stopped',async()=>{
  const f=fixture(),descendant="require('fs').writeFileSync('descendant-ready',JSON.stringify({pid:process.pid}));setInterval(()=>{},1000)";
  const args=['-e',`require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore',windowsHide:true});require('fs').writeFileSync('parent-ready',JSON.stringify({pid:process.pid}));setInterval(()=>{},1000)`];
  let starting!:()=>void;const started=new Promise<void>(resolve=>{starting=resolve;});
  const service=new WorkspaceService(f.stores[0]!,{...authorized(f,args),checkpoint:async record=>{if(record.phase==='setup_running')starting();}}),controller=new AbortController();
  const preparing=service.prepare({...f.request,setup:setup(args)},controller.signal);
  // Attach the handler before waiting so an early launch failure cannot be unhandled.
  const result=preparing.then(record=>({record}),error=>({error}));
  try{
    await Promise.race([started,result.then(outcome=>{if('error' in outcome)throw outcome.error;throw new Error('fixture_setup_finished_before_barrier');})]);
    const cwd=join(f.request.controlRoot,'w1');await barrier(join(cwd,'parent-ready'));await barrier(join(cwd,'descendant-ready'));controller.abort();
    const outcome=await result;if('error' in outcome)throw outcome.error;const record=outcome.record;
    expect(record.phase).toBe('preserved');expect(record.setupStatus).toBe('failed');expect(record.payload.setupEvidence?.writerStopped).toBe(true);
    const parent=JSON.parse(readFileSync(join(cwd,'parent-ready'),'utf8')) as {pid:number},child=JSON.parse(readFileSync(join(cwd,'descendant-ready'),'utf8')) as {pid:number};
    const members=record.payload.setupEvidence?.members??[];expect(members.map(member=>member.pid)).toContain(parent.pid);expect(members.map(member=>member.pid)).toContain(child.pid);
    for(const member of members){expect(member.birth).not.toBe('');expect(()=>process.kill(member.pid,0)).toThrow();}
    expect(existsSync(join(cwd,'descendant-ready'))).toBe(true);expect(existsSync(join(f.source,'descendant-ready'))).toBe(false);
    writeFileSync(join(f.root,'cancellation-evidence.json'),JSON.stringify(record,null,2));
  }finally{controller.abort();await result;await service.close();f.close();}
});

test.skipIf(process.platform!=='win32').each(['intent','occupied','registered','materialized','ready'] as const)(
  'W06 actual process death at %s reconciles durable SQLite/Git/filesystem and native reservation',async phase=>{
    const f=fixture(),database=join(f.root,'a','runtime.db'),input=join(f.root,'crash-input.json');f.stores[0]!.close();
    writeFileSync(input,JSON.stringify({request:f.request,database,binary,phase}));
    const child=spawn(process.execPath,['--import','tsx',resolve('packages/orchestrator/tests/workspace-crash-peer.ts'),input],
      {cwd:process.cwd(),windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
    let errors='';child.stderr?.on('data',chunk=>{errors=(errors+String(chunk)).slice(-4096);});
    const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));let service:WorkspaceService|undefined;
    try{
      const checkpoint=await new Promise<WorkspaceRecord>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error(`fixture_checkpoint_timeout:${errors}`)),15000);
        child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',()=>{clearTimeout(timer);reject(new Error(`fixture_peer_closed:${errors}`));});
        child.on('message',message=>{const value=message as {type:string;record?:WorkspaceRecord;message?:string};
          clearTimeout(timer);if(value.type==='checkpoint')resolve(value.record!);else reject(new Error(value.message??'fixture_peer_failed'));});
      });
      if(phase==='intent'||phase==='occupied')expect(existsSync(checkpoint.cwd)).toBe(false);
      child.kill('SIGKILL');await exited;f.stores[0]=new RuntimeStore(database);service=new WorkspaceService(f.stores[0],{locks:f.locks});
      const recovered=await service.reconcile('w1');expect(recovered.phase).toBe('ready');expect(recovered.lastOpId).toBe('op1');expect(recovered.ownerEpoch).toBe(2);
      expect(recovered.reservationPath).toBe(checkpoint.reservationPath);expect(recovered.baselineSha).toBe(f.request.selectedCommit);
      expect(readFileSync(join(recovered.cwd,'code.txt'),'utf8')).toBe('baseline\n');
      expect(f.git('worktree','list','--porcelain').match(/detached/g)).toHaveLength(1);
      writeFileSync(join(f.root,'restart-evidence.json'),JSON.stringify({phase,checkpoint,recovered},null,2));
    }finally{child.kill('SIGKILL');await exited;await service?.close();f.close();}
  });
