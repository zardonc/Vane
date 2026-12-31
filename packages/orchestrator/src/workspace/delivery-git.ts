import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { sameExecutionIdentity, type ExecutionIdentity, type RuntimePlatformPort } from '@vane/agent-gateway';

export const hash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
export function git(cwd:string,args:readonly string[],input?:Buffer,index?:string,signal?:AbortSignal):Promise<Buffer>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  return new Promise((done,reject)=>{
    const child=execFile('git',[...(args[0]==='check-ignore'?[]:['--literal-pathspecs']),'-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0','-c','core.fsmonitor=false','-C',cwd,...args],
      {encoding:'buffer',windowsHide:true,timeout:30000,maxBuffer:64*1024*1024,...(signal?{signal}:{}),env:{...env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',...(index?{GIT_INDEX_FILE:index}:{}),
        GIT_AUTHOR_NAME:'Vane',GIT_AUTHOR_EMAIL:'vane@localhost',GIT_COMMITTER_NAME:'Vane',GIT_COMMITTER_EMAIL:'vane@localhost'}},
      (error,stdout)=>error?reject(error):done(stdout));
    child.stdin?.on('error',()=>{});child.stdin?.end(input);
  });
}
export async function text(cwd:string,args:readonly string[],input?:Buffer,index?:string){return (await git(cwd,args,input,index)).toString('utf8').trim();}
export async function noLinks(path:string){
  for(let current=resolve(path);;current=dirname(current)){
    try{if((await lstat(current)).isSymbolicLink())throw new Error('DELIVERY_LINK_UNVERIFIED');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    if(dirname(current)===current)return;
  }
}
export async function writeSynced(path:string,bytes:string|Buffer){const file=await open(path,'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}}
export async function diskDigest(root:string):Promise<string>{
  const digest=createHash('sha256');let total=0;
  async function walk(directory:string){
    for(const name of (await readdir(directory)).sort()){
      if(directory===root&&name==='.git')continue;
      const path=join(directory,name);await noLinks(path);const stat=await lstat(path,{bigint:true});
      digest.update(JSON.stringify([path.slice(root.length),stat.mode.toString(),stat.size.toString(),stat.ino.toString(),stat.mtimeNs.toString(),stat.ctimeNs.toString()]));
      if(stat.isDirectory())await walk(path);
      else if(stat.isFile()){total+=Number(stat.size);if(total>128*1024*1024)throw new Error('DELIVERY_CAPACITY_EXCEEDED');digest.update(await readFile(path));}
      else throw new Error('DELIVERY_TYPE_UNVERIFIED');
    }
  }
  await noLinks(root);await walk(root);return digest.digest('hex');
}
/** Native reconciliation confirms process state; immutable runtime identity is read and rebound on both sides of that IPC. */
export async function stoppedProof(runtime:RuntimePlatformPort,recordPath:string,identity:ExecutionIdentity):Promise<void>{
  await noLinks(recordPath);const before=await readFile(recordPath),record=JSON.parse(before.toString()) as {operationId:string;ownerIncarnation:string;workspaceId:string;executionIdentity:ExecutionIdentity};
  if(record.operationId!==identity.runId||record.ownerIncarnation!==identity.ownerIncarnation||record.workspaceId!==identity.workspaceId
    ||!record.executionIdentity||!sameExecutionIdentity(record.executionIdentity,identity))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
  const evidence=await runtime.reconcile({recordPath,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId});
  if(evidence.writerStopped!==true||!before.equals(await readFile(recordPath)))throw new Error('WORKSPACE_PHYSICAL_STOP_REQUIRED');
}
export function assertObject(type:'tree'|'commit'|'blob',bytes:Buffer,sha:string){
  const actual=createHash(sha.length===64?'sha256':'sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex');
  if(actual!==sha)throw new Error('DELIVERY_ARTIFACT_TAMPERED');
}
