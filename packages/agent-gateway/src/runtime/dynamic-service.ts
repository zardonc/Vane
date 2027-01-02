import type { OwnedRuntime,ProcessIdentity,RuntimeEvidence } from './platform.js';
export interface DynamicServiceReady {readonly port:number;readonly instanceId:string;readonly ready:boolean;readonly process:ProcessIdentity}
export type DynamicServiceAdapter={readonly supportsDynamicPort:false}|{readonly supportsDynamicPort:true;
  /** Trusted adapter actually binds port zero inside the owned process and returns its instance/readiness handshake. */
  bind(request:{readonly port:0;readonly instanceId:string;readonly cwd:string;readonly databasePath:string|undefined;readonly abort:AbortSignal}):Promise<DynamicServiceReady>};
export interface DynamicService extends DynamicServiceReady {stop():Promise<RuntimeEvidence>}
const states=new WeakMap<OwnedRuntime,'binding'|'live'|'unknown'|'stopped'>();
/** No port probing/pool or PORT=0 convention. Native membership and the adapter handshake are both required. */
export async function bindDynamicService(runtime:OwnedRuntime,adapter:DynamicServiceAdapter,options:{readonly instanceId:string;readonly previous?:'stopped'|'live'|'unknown';readonly abort?:AbortSignal;readonly deadline?:number}):Promise<DynamicService>{
  if(!adapter.supportsDynamicPort)throw new Error('DYNAMIC_PORT_UNSUPPORTED');
  if(options.previous&&options.previous!=='stopped'||states.has(runtime)&&states.get(runtime)!=='stopped')throw new Error('PREVIOUS_SERVICE_LIVE_OR_UNKNOWN');
  if(!options.instanceId)throw new Error('SERVICE_INSTANCE_REQUIRED');
  const deadline=options.deadline??Date.now()+5000,controller=new AbortController(),signal=options.abort?AbortSignal.any([options.abort,controller.signal]):controller.signal;
  if(signal.aborted||deadline<=Date.now())throw new Error('SERVICE_CANCELED_OR_DEADLINE');
  states.set(runtime,'binding');let timer:ReturnType<typeof setTimeout>|undefined,failed!:()=>void;
  const canceled=new Promise<never>((_,reject)=>{failed=()=>reject(new Error('SERVICE_CANCELED_OR_DEADLINE'));signal.addEventListener('abort',failed,{once:true});timer=setTimeout(()=>controller.abort(),Math.min(2147483647,deadline-Date.now()));});
  try{
    const result=await Promise.race([adapter.bind({port:0,instanceId:options.instanceId,cwd:runtime.request.cwd,databasePath:runtime.request.env?.VANE_WORKSPACE_DB,abort:signal}),canceled]);
    signal.throwIfAborted();
    if(!Number.isInteger(result.port)||result.port<1||result.port>65535||result.instanceId!==options.instanceId||result.ready!==true)throw new Error('SERVICE_READINESS_OR_INSTANCE_UNKNOWN');
    const evidence=await runtime.inspect();
    if(evidence.phase!=='running'||!evidence.members?.some(member=>member.pid===result.process.pid&&member.birth===result.process.birth&&member.bootId===result.process.bootId))throw new Error('SERVICE_OWNERSHIP_UNKNOWN');
    await runtime.trackService(result.process);signal.throwIfAborted();states.set(runtime,'live');let stopping:Promise<RuntimeEvidence>|undefined;
    return Object.freeze({...result,process:Object.freeze({...result.process}),stop:()=>stopping??=runtime.stop({graceMs:0,deadlineMs:5000}).then(evidence=>{
      states.set(runtime,evidence.writerStopped?'stopped':'unknown');if(!evidence.writerStopped)throw new Error('SERVICE_STOP_UNKNOWN');return evidence;
    }).catch(error=>{states.set(runtime,'unknown');stopping=undefined;throw error;})});
  }catch(error){states.set(runtime,'unknown');runtime.fence();throw error;}
  finally{if(timer)clearTimeout(timer);signal.removeEventListener('abort',failed);}
}
