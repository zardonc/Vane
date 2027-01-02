import { mkdir,mkdtemp,readFile,access } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { createConnection } from 'node:net';
import { expect,test } from 'vitest';
import { NativeRuntimePlatform,bindDynamicService } from '../src/index.js';

test.skipIf(process.platform!=='win32')('W03 dynamic service uses actual bind0 port/instance/readiness in the same native-owned process; oldlive/unknown/unsupported refuse',async()=>{
  const parent=resolve('target/issue-29/service-fixtures');await mkdir(parent,{recursive:true});const root=await mkdtemp(join(parent,'case-'));
  const platform=new NativeRuntimePlatform(resolve('target/debug/vane-mcp.exe'));
  const identity={workspaceId:'service',ownerIncarnation:'owner',runId:'run',runEpoch:1,expectedTurnId:'turn',requirementRevision:1},instanceId='owned-instance';
  const runtime=await platform.start({operationId:'run',ownerIncarnation:'owner',workspaceId:'service',executionIdentity:identity,recordPath:join(root,'owner.json'),command:process.execPath,
    args:['-e',`const fs=require('node:fs'),net=require('node:net');const server=net.createServer(socket=>socket.end('${instanceId}'));server.listen(0,'127.0.0.1',()=>fs.writeFileSync('service.json',JSON.stringify({port:server.address().port,pid:process.pid,instanceId:'${instanceId}',ready:true})));`],cwd:root,mode:'cooperative',purpose:'engineering',cliGitDependencies:{gitAdd:false,gitCommit:false,indexLock:false}});
  const unsupported={supportsDynamicPort:false as const};
  try{
    await expect(bindDynamicService(runtime,unsupported,{instanceId})).rejects.toThrow('UNSUPPORTED');
    const adapter={supportsDynamicPort:true as const,async bind(request:{port:0;instanceId:string}){
      expect(request.port).toBe(0);await runtime.release();const end=Date.now()+5000;
      while(true){try{await access(join(root,'service.json'));break;}catch{if(Date.now()>=end)throw new Error('fixture_barrier_timeout');await new Promise(resolve=>setTimeout(resolve,10));}}
      const result=JSON.parse(await readFile(join(root,'service.json'),'utf8')) as {pid:number;port:number;instanceId:string;ready:boolean};expect(result.pid).toBe(runtime.starting.process!.pid);
      return {...result,process:runtime.starting.process!};
    }};
    await expect(bindDynamicService(runtime,adapter,{instanceId,previous:'live'})).rejects.toThrow('PREVIOUS_SERVICE');
    await expect(bindDynamicService(runtime,adapter,{instanceId,previous:'unknown'})).rejects.toThrow('PREVIOUS_SERVICE');
    const service=await bindDynamicService(runtime,adapter,{instanceId});expect(service.port).toBeGreaterThan(0);
    const marker=await new Promise<string>((resolve,reject)=>{const socket=createConnection({host:'127.0.0.1',port:service.port});let text='';socket.on('data',chunk=>{text+=String(chunk);});socket.on('end',()=>resolve(text));socket.on('error',reject);});expect(marker).toBe(instanceId);
    expect((await runtime.inspect()).members?.some(member=>member.pid===service.process.pid&&member.birth===service.process.birth)).toBe(true);
    const evidence=await service.stop();expect(evidence.writerStopped).toBe(true);expect(()=>process.kill(service.process.pid,0)).toThrow();
  }finally{await runtime.close();}
});
