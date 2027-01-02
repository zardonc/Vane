import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

export interface NativeEntityLease {release():Promise<void>;onLost(listener:()=>void):void;readonly physicalIdentity:string;readonly canonicalPath:string;
  /** Diagnostic identity of this spawned lock peer; never a writer-stop or takeover proof. */
  readonly ownerProcessId?:number}
/** Permanent reservation files are entities; exclusive creation of the file itself is never the lock. */
export async function acquireEntityLock(binary:string,path:string,signal?:AbortSignal):Promise<NativeEntityLease>{
  signal?.throwIfAborted();const child=spawn(binary,['lock'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});const operationId=randomUUID(),ownerIncarnation=randomUUID(),lines=createInterface({input:child.stdout});
  const completion=new Promise<void>(resolve=>child.once('close',()=>resolve()));let released=false;
  const abort=()=>child.kill();signal?.addEventListener('abort',abort,{once:true});
  try{
    const acquired=await new Promise<{physicalIdentity:string;canonicalPath:string}>((resolve,reject)=>{
      const timer=setTimeout(()=>{child.kill();reject(new Error('WORKSPACE_LOCK_TIMEOUT'));},4000);
      const fail=(error:Error)=>{clearTimeout(timer);reject(error);};
      child.once('error',()=>fail(new Error('WORKSPACE_LOCK_UNAVAILABLE')));child.once('close',()=>fail(new Error('WORKSPACE_LOCK_LOST')));
      lines.on('line',line=>{try{
        const message=JSON.parse(line) as {type:string;operationId:string;code?:string;physicalIdentity?:string;canonicalPath?:string};
        if(message.operationId!==operationId)return;
        if(message.type==='waiting')return;
        if(message.type==='acquired'&&message.physicalIdentity&&message.canonicalPath){clearTimeout(timer);resolve({physicalIdentity:message.physicalIdentity,canonicalPath:message.canonicalPath});}
        else if(message.type==='error')fail(new Error(`WORKSPACE_LOCK_${message.code??'ERROR'}`));
        else fail(new Error('WORKSPACE_LOCK_PROTOCOL'));
      }catch{fail(new Error('WORKSPACE_LOCK_PROTOCOL'));}});
      child.stdin.write(JSON.stringify({type:'acquire',operationId,ownerIncarnation,deadline:Date.now()+3000,kind:'target',path,mode:'exclusive'})+'\n');
    });
    signal?.removeEventListener('abort',abort);
    return {...acquired,...(child.pid?{ownerProcessId:child.pid}:{}),onLost(listener){if(child.exitCode!==null||child.signalCode!==null)listener();else child.once('close',()=>{if(!released)listener();});},
      async release(){if(released)return;released=true;child.stdin.end(JSON.stringify({type:'release',operationId,ownerIncarnation})+'\n');
        const timer=setTimeout(()=>child.kill(),3000);await completion;clearTimeout(timer);lines.close();}};
  }catch(error){child.stdin.end();child.kill();await completion;lines.close();throw error;}
  finally{signal?.removeEventListener('abort',abort);}
}
