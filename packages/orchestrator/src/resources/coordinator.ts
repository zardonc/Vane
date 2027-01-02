export type ResourceKind='RunnerSlot'|'GitCommonLock'|'VerifySemaphore'|'TargetRWLock';
export interface ResourceRequest {
  readonly kind:ResourceKind;readonly key:string;readonly requestId?:string;readonly ownerToken:string;
  readonly deadline:number;readonly abort?:AbortSignal;readonly mode?:'read'|'write';readonly capacity?:number;
}
export interface ResourcePermit { readonly request:ResourceRequest;release(ownerToken:string):boolean }
interface Waiting {request:ResourceRequest;resolve:(permit:ResourcePermit)=>void;reject:(error:Error)=>void;cleanup:()=>void}
interface Queue {kind:ResourceKind;key:string;capacity:number;active:Map<symbol,ResourceRequest>;waiting:Waiting[]}

/** Instance-local admission only. Shared filesystem entities still require their native OS locks. */
export class ResourceCoordinator {
  private readonly queues=new Map<string,Queue>();
  private closed=false;
  private sequence=0;
  snapshot(){return [...this.queues.values()].map(queue=>({kind:queue.kind,key:queue.key,active:[...queue.active.values()],waiting:queue.waiting.map(item=>item.request)}));}
  assertCanWait(ownerToken:string,waitingFor:'model'|'children'|'resource'){
    const held=[...this.queues.values()].flatMap(queue=>[...queue.active.values()]).filter(request=>request.ownerToken===ownerToken);
    if([...this.queues.values()].some(queue=>queue.waiting.some(item=>item.request.ownerToken===ownerToken))||held.some(request=>request.kind==='GitCommonLock'||request.kind==='TargetRWLock')
      ||waitingFor==='children'&&held.some(request=>request.kind==='RunnerSlot'))throw new Error('RESOURCE_NESTED_WAIT_FORBIDDEN');
  }
  acquire(input:ResourceRequest):Promise<ResourcePermit>{
    const request=Object.freeze({...input,requestId:input.requestId??`resource-${++this.sequence}`,mode:input.mode??'write'});
    if(this.closed)return Promise.reject(new Error('RESOURCE_CLOSED'));
    if(!['RunnerSlot','GitCommonLock','VerifySemaphore','TargetRWLock'].includes(request.kind)||!request.key||!request.ownerToken
      ||!Number.isSafeInteger(request.deadline)||!Number.isSafeInteger(request.capacity??1)||(request.capacity??1)<1
      ||!['read','write'].includes(request.mode)||request.kind!=='TargetRWLock'&&request.mode==='read')return Promise.reject(new Error('RESOURCE_INVALID_REQUEST'));
    if(request.abort?.aborted)return Promise.reject(new Error('RESOURCE_CANCELED'));
    if(request.deadline<=Date.now())return Promise.reject(new Error('RESOURCE_DEADLINE'));
    const id=JSON.stringify([request.kind,request.key]);
    let queue=this.queues.get(id);
    if(!queue){queue={kind:request.kind,key:request.key,capacity:request.kind==='TargetRWLock'?Number.MAX_SAFE_INTEGER:request.capacity??1,active:new Map(),waiting:[]};this.queues.set(id,queue);}
    if([...queue.active.values(),...queue.waiting.map(item=>item.request)].some(item=>item.ownerToken===request.ownerToken))return Promise.reject(new Error('RESOURCE_REACQUIRE_OR_UPGRADE_FORBIDDEN'));
    if(request.kind!=='TargetRWLock'&&queue.capacity!==(request.capacity??1))return Promise.reject(new Error('RESOURCE_CAPACITY_CHANGED'));
    try{this.assertCanWait(request.ownerToken,'resource');}catch(error){if(!queue.active.size&&!queue.waiting.length)this.queues.delete(id);return Promise.reject(error);}
    const selected=queue;
    return new Promise((resolve,reject)=>{
      const remove=(code:string)=>{const index=selected.waiting.indexOf(waiting);if(index<0)return;selected.waiting.splice(index,1);waiting.cleanup();reject(new Error(code));this.drain(id,selected);};
      const canceled=()=>remove('RESOURCE_CANCELED');
      const timer=setTimeout(()=>remove('RESOURCE_DEADLINE'),Math.min(2147483647,request.deadline-Date.now()));
      const waiting:Waiting={request,resolve,reject,cleanup:()=>{clearTimeout(timer);request.abort?.removeEventListener('abort',canceled);}};
      selected.waiting.push(waiting);request.abort?.addEventListener('abort',canceled,{once:true});this.drain(id,selected);
    });
  }
  private drain(id:string,queue:Queue){
    while(queue.waiting.length){
      // Target writers overtake waiting readers, preserving FIFO within each class.
      const writer=queue.kind==='TargetRWLock'?queue.waiting.findIndex(item=>item.request.mode==='write'):-1;
      const index=writer>=0?writer:0,item=queue.waiting[index]!;
      if(item.request.deadline<=Date.now()||item.request.abort?.aborted){queue.waiting.splice(index,1);item.cleanup();item.reject(new Error(item.request.abort?.aborted?'RESOURCE_CANCELED':'RESOURCE_DEADLINE'));continue;}
      const exclusive=queue.kind==='TargetRWLock'&&item.request.mode==='write';
      if(queue.active.size>=queue.capacity||exclusive&&queue.active.size>0||[...queue.active.values()].some(request=>queue.kind==='TargetRWLock'&&request.mode==='write'))break;
      queue.waiting.splice(index,1);item.cleanup();const token=Symbol();queue.active.set(token,item.request);let released=false;
      item.resolve(Object.freeze({request:item.request,release:(ownerToken:string)=>{
        if(ownerToken!==item.request.ownerToken)return false;
        if(released)return true;
        if(queue.active.get(token)!==item.request)return false;
        released=true;queue.active.delete(token);this.drain(id,queue);return true;
      }}));
    }
    if(!queue.active.size&&!queue.waiting.length)this.queues.delete(id);
  }
  close(){this.closed=true;for(const [id,queue] of this.queues){for(const item of queue.waiting.splice(0)){item.cleanup();item.reject(new Error('RESOURCE_CLOSED'));}if(!queue.active.size)this.queues.delete(id);}}
}
