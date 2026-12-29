import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { sameExecutionIdentity, type AgentDriver, type ExecutionIdentity, type NormalizedAgentEvent, type TurnHandle } from '../driver/contracts.js';

export interface ProcessIdentity { readonly pid:number; readonly birth:string; readonly bootId:string }
export interface RuntimeStart {
  readonly operationId:string; readonly ownerIncarnation:string; readonly workspaceId:string;
  readonly recordPath:string; readonly command:string; readonly args?:readonly string[]; readonly cwd:string;
  readonly env?:Readonly<Record<string,string>>; readonly mode:'cooperative'|'os_sandbox';
  readonly cliTemporaryPaths?:readonly string[]; readonly gitMetadataPaths?:readonly string[]; readonly outputPath?:string;
  /** Engineering exercises system primitives; it never authorizes a production write task. */
  readonly purpose:'engineering'|'code_write';
}
export interface RuntimeEvidence {
  readonly type:string; readonly phase?:string; readonly process?:ProcessIdentity; readonly members?:readonly ProcessIdentity[];
  readonly writerStopped:boolean; readonly takeoverAllowed:false; readonly codeWriteAuthorized?:false;
  readonly [key:string]:unknown;
}
export interface StopDeadline { readonly graceMs:number; readonly deadlineMs:number }
export interface OwnedRuntime {
  readonly request:RuntimeStart; readonly starting:RuntimeEvidence;
  release():Promise<RuntimeEvidence>;
  inspect():Promise<RuntimeEvidence>;
  trackService(process:ProcessIdentity):Promise<RuntimeEvidence>;
  stop(deadline:StopDeadline):Promise<RuntimeEvidence>;
  close():Promise<void>;
}
export interface RuntimePlatformPort {
  start(request:RuntimeStart):Promise<OwnedRuntime>;
  capabilities():Promise<RuntimeEvidence>;
  reconcile(request:{readonly recordPath:string;readonly ownerIncarnation:string;readonly workspaceId:string}):Promise<RuntimeEvidence>;
}

class Peer {
  private readonly child:ChildProcessWithoutNullStreams;
  private readonly exited:Promise<void>;
  private pending:{resolve:(value:RuntimeEvidence)=>void;reject:(reason:Error)=>void;timer:NodeJS.Timeout}|undefined;
  private buffer='';
  private failed?:Error;
  constructor(binary:string) {
    this.child=spawn(binary,['runtime'],{windowsHide:true,stdio:'pipe'});
    this.exited=new Promise(resolve=>this.child.once('close',()=>resolve()));
    this.child.stdout.setEncoding('utf8').on('data',(chunk:string)=>this.consume(chunk));
    this.child.stderr.on('data',()=>{});
    this.child.stdin.on('error',()=>this.fail(new Error('NATIVE_INPUT_FAILED')));
    this.child.on('error',()=>this.fail(new Error('NATIVE_LAUNCH_FAILED')));
    this.child.on('close',()=>this.fail(new Error('NATIVE_OWNER_LOST_STOP_UNCONFIRMED')));
  }
  private consume(chunk:string) {
    this.buffer+=chunk;
    if(Buffer.byteLength(this.buffer)>262144)return this.fail(new Error('NATIVE_OUTPUT_LIMIT'));
    let boundary:number;
    while((boundary=this.buffer.indexOf('\n'))>=0) {
      const line=this.buffer.slice(0,boundary);this.buffer=this.buffer.slice(boundary+1);
      const pending=this.pending;
      if(!pending)return this.fail(new Error('NATIVE_UNEXPECTED_RESPONSE'));
      try {
        const value:unknown=JSON.parse(line);
        if(!value||typeof value!=='object'||Array.isArray(value)||typeof (value as RuntimeEvidence).type!=='string')throw new Error('NATIVE_INVALID_RESPONSE');
        this.pending=undefined;clearTimeout(pending.timer);
        const evidence=value as RuntimeEvidence;
        if(evidence.type==='error')pending.reject(new Error(String(evidence.code??'NATIVE_FAILED')));
        else pending.resolve(Object.freeze(evidence));
      }catch(error){const failure=error instanceof Error?error:new Error('NATIVE_INVALID_RESPONSE');pending.reject(failure);this.fail(failure);}
    }
  }
  private fail(error:Error) {
    this.failed??=error;
    if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(error);this.pending=undefined;}
    this.child.kill();
  }
  request(message:unknown,timeoutMs=5000):Promise<RuntimeEvidence> {
    if(this.failed)return Promise.reject(this.failed);
    if(this.pending)return Promise.reject(new Error('NATIVE_OPERATION_ACTIVE'));
    const line=JSON.stringify(message)+'\n';
    if(Buffer.byteLength(line)>65536)return Promise.reject(new Error('NATIVE_REQUEST_LIMIT'));
    return new Promise((resolve,reject)=> {
      const timer=setTimeout(()=>this.fail(new Error('NATIVE_DEADLINE_STOP_UNCONFIRMED')),timeoutMs);
      this.pending={resolve,reject,timer};
      this.child.stdin.write(line,error=>{if(error)this.fail(new Error('NATIVE_INPUT_FAILED'));});
    });
  }
  async close():Promise<void> {
    this.child.stdin.end();
    let timer:NodeJS.Timeout|undefined;
    try {await Promise.race([this.exited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{this.child.kill();reject(new Error('NATIVE_CLOSE_STOP_UNCONFIRMED'));},5000);})]);}
    finally{if(timer)clearTimeout(timer);}
  }
}

/** Single vane-mcp executable. No scheduling, sandbox or R09 approval is inferred. */
export class NativeRuntimePlatform implements RuntimePlatformPort {
  constructor(private readonly binary:string) {}
  async start(request:RuntimeStart):Promise<OwnedRuntime> {
    if(request.purpose!=='engineering')throw new Error('CODE_WRITE_DISABLED');
    const {purpose,...native}=request;void purpose;
    const peer=new Peer(this.binary);
    let fenced=false;
    try {
      const starting=await peer.request({type:'start',...native});
      if(starting.type!=='starting'||starting.writerStopped!==false||starting.takeoverAllowed!==false||!starting.process)throw new Error('NATIVE_START_UNCONFIRMED');
      const command=(type:string,extra:object={})=>peer.request({type,operationId:request.operationId,ownerIncarnation:request.ownerIncarnation,...extra});
      return Object.freeze({request:Object.freeze({...request}),starting,
        release:()=>fenced?Promise.reject(new Error('RELEASE_FENCED')):command('release'),
        inspect:()=>command('inspect'),trackService:(process:ProcessIdentity)=>command('track_service',{process}),
        stop:(deadline:StopDeadline)=>{
          fenced=true;
          if(!Number.isSafeInteger(deadline.graceMs)||!Number.isSafeInteger(deadline.deadlineMs)||deadline.graceMs<0||deadline.deadlineMs<=0||deadline.graceMs>deadline.deadlineMs||deadline.deadlineMs>30000)return Promise.reject(new Error('INVALID_STOP_DEADLINE'));
          return peer.request({type:'stop',operationId:request.operationId,ownerIncarnation:request.ownerIncarnation,...deadline},deadline.deadlineMs+1000);
        },close:()=>{fenced=true;return peer.close();},
      });
    }catch(error){await peer.close().catch(()=>{});throw error;}
  }
  private async once(message:unknown):Promise<RuntimeEvidence> {
    const peer=new Peer(this.binary);try{return await peer.request(message);}finally{await peer.close();}
  }
  capabilities():Promise<RuntimeEvidence>{return this.once({type:'capabilities'});}
  reconcile(request:{readonly recordPath:string;readonly ownerIncarnation:string;readonly workspaceId:string}):Promise<RuntimeEvidence>{return this.once({type:'reconcile',...request});}
}

/** Engineering control composition. Callers must bind the actual provider to this owned process.
 * No production driver/task wiring is enabled by this class. Protocol close is not exit evidence. */
export class OwnedExecutionController {
  private fenced=false;
  private stopping?:Promise<RuntimeEvidence>;
  constructor(private readonly driver:AgentDriver,private readonly turn:TurnHandle,private readonly runtime:OwnedRuntime,
    private readonly audit:(event:NormalizedAgentEvent)=>void) {
    const identity=turn.identity;
    if(runtime.request.operationId!==identity.runId||runtime.request.ownerIncarnation!==identity.ownerIncarnation||runtime.request.workspaceId!==identity.workspaceId)throw new Error('OWNED_EXECUTION_BINDING_MISMATCH');
  }
  canDispatch(identity:ExecutionIdentity):boolean{return !this.fenced&&sameExecutionIdentity(this.turn.identity,identity);}
  accept(event:NormalizedAgentEvent):boolean {
    if(this.fenced||event.sessionId!==this.turn.sessionId||!sameExecutionIdentity(this.turn.identity,event.identity)){this.audit(event);return false;}return true;
  }
  stop(identity:ExecutionIdentity,deadline:StopDeadline):Promise<RuntimeEvidence> {
    if(!sameExecutionIdentity(this.turn.identity,identity))return Promise.reject(new Error('stale_identity'));
    if(!Number.isSafeInteger(deadline.graceMs)||!Number.isSafeInteger(deadline.deadlineMs)||deadline.graceMs<0||deadline.deadlineMs<=0||deadline.graceMs>deadline.deadlineMs||deadline.deadlineMs>30000)return Promise.reject(new Error('INVALID_STOP_DEADLINE'));
    this.fenced=true;
    return this.stopping??=this.stopOwned(identity,deadline);
  }
  private async stopOwned(identity:ExecutionIdentity,deadline:StopDeadline):Promise<RuntimeEvidence> {
    const start=Date.now();let timer:NodeJS.Timeout|undefined;
    try {
      await Promise.race([Promise.resolve().then(()=>this.driver.interruptTurn(this.turn,identity)).catch(()=>{}),
        new Promise<void>(resolve=>{timer=setTimeout(resolve,deadline.graceMs);})]);
    }finally{if(timer)clearTimeout(timer);}
    const remaining=Math.max(1,deadline.deadlineMs-(Date.now()-start));
    const evidence=await this.runtime.stop({graceMs:0,deadlineMs:remaining});
    if(evidence.writerStopped!==true)return {...evidence,type:'unknown',writerStopped:false,takeoverAllowed:false};
    return evidence;
  }
}
