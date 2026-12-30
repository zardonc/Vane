import { fork } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { acquireEntityLock, NativeRuntimePlatform } from '@vane/agent-gateway';
import { RuntimeStore, WorkspaceService, DeliveryService, ResourceCoordinator, type DeliveryRecord } from '../src/index.js';
import { binary } from './delivery-fixture.js';

for(const phase of ['intent','staged','before_pin'])test.skipIf(process.platform!=='win32')(`W10 actual SIGKILL at ${phase} reopens SQLite/Git/FS with preserved artifact and no blind takeover`,async()=>{
  const child=fork(fileURLToPath(new URL('./delivery-crash-peer.ts',import.meta.url)),[phase],{execArgv:['--import','tsx'],silent:true,env:{...process.env,VANE_NATIVE_BINARY:binary}});
  let stderr='';child.stderr?.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-1500);});
  try{
    const message=await new Promise<{root:string;delivery:DeliveryRecord}>((done,reject)=>{
      const timer=setTimeout(()=>reject(new Error('fixture_checkpoint_timeout')),20000);
      child.once('message',value=>{clearTimeout(timer);done(value as {root:string;delivery:DeliveryRecord});});child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',code=>{clearTimeout(timer);reject(new Error(`fixture_early_exit_${code}: ${stderr}`));});
    });const root=message.root;child.kill('SIGKILL');await new Promise<void>(done=>child.once('exit',()=>done()));
    const store=new RuntimeStore(join(root,'runtime.db')),resources=new ResourceCoordinator(),runtime=new NativeRuntimePlatform(binary);
    const workspaces=new WorkspaceService(store,{locks:{acquire:(path,signal)=>acquireEntityLock(binary,path,signal)},runtime}),delivery=new DeliveryService(store,workspaces,resources,{runtime});
    try{
      const record=await workspaces.reconcile('w'),artifact=record.payload.delivery!;expect(artifact.phase).toBe('freezing');expect(readFileSync(join(record.cwd,'code'),'utf8')).toBe('base\r\n');
      if(phase!=='intent')expect(existsSync(join(artifact.directory,'files','code'))).toBe(true);
      if(phase==='before_pin')expect(existsSync(join(artifact.directory,'manifest.json'))).toBe(true);
      await expect(delivery.freeze({workspaceId:'w',artifactId:'replacement',identity:artifact.identity,targetRef:'refs/heads/main',targetSha:record.baselineSha})).rejects.toThrow();
      expect(delivery.get('w')?.operationId).toBe(artifact.operationId);expect(readFileSync(join(record.cwd,'code'),'utf8')).toBe('base\r\n');
    }finally{await delivery.close();resources.close();await workspaces.close();store.close();}
  }finally{if(child.exitCode===null&&!child.killed)child.kill('SIGKILL');}
});
