import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { OwnedRuntime } from '../../runtime/platform.js';
import type { StdioOptions } from './transport.js';
import { stdioLaunchEnvironment } from '../../runtime/stdio-launch.js';

/** Engineering-only protocol channel. The same native owner contains supervisor/provider. */
export class OwnedStdioConnection {
  private closing:Promise<void>|undefined;
  private writerStopped=false;
  private constructor(readonly runtime:OwnedRuntime,private readonly socket:Socket) {}
  static async launch(options:StdioOptions,cwd:string,onData:(chunk:string)=>void,onFailure:()=>void):Promise<OwnedStdioConnection> {
    const owned=options.owned;
    if(!owned||owned.request.cwd!==cwd||!owned.request.executionIdentity||owned.request.command!==options.command||JSON.stringify(owned.request.args??[])!==JSON.stringify(options.args??[]))throw new Error('OWNED_STDIO_BINDING_MISMATCH');
    const launchEnv=stdioLaunchEnvironment({...process.env,...options.env});
    const token=randomUUID();let runtime:OwnedRuntime|undefined;let socket:Socket|undefined;
    let accept!:(connection:OwnedStdioConnection)=>void;let reject!:(error:Error)=>void;
    const connected=new Promise<OwnedStdioConnection>((resolve,fail)=>{accept=resolve;reject=fail;});
    // Attach a handler before native launch; a failed launch must not leave a rejection unobserved.
    void connected.catch(()=>{});
    const server=createServer(peer=>{
      socket=peer;server.close();peer.setEncoding('utf8');let buffer='';let bound=false;
      peer.on('error',()=>{reject(new Error('OWNED_STDIO_CHANNEL_FAILED'));if(bound)onFailure();});
      peer.on('close',()=>{reject(new Error('OWNED_STDIO_CHANNEL_CLOSED'));if(bound)onFailure();});
      const handshake=(chunk:string)=>{
        buffer+=chunk;if(Buffer.byteLength(buffer)>4096){peer.destroy();reject(new Error('OWNED_STDIO_HANDSHAKE_LIMIT'));return;}
        const end=buffer.indexOf('\n');if(end<0)return;
        peer.pause();peer.off('data',handshake);
        void (async()=>{
          const message:unknown=JSON.parse(buffer.slice(0,end));
          if(!message||typeof message!=='object'||!('token' in message)||!('pid' in message)||message.token!==token||message.pid!==runtime?.starting.process?.pid)throw new Error('OWNED_STDIO_IDENTITY_MISMATCH');
          const owner=runtime;if(!owner)throw new Error('OWNED_STDIO_OWNER_MISSING');
          const inspection=await owner.inspect();
          if(inspection.phase!=='running'||!inspection.members?.some(member=>member.pid===runtime!.starting.process!.pid&&member.birth===runtime!.starting.process!.birth&&member.bootId===runtime!.starting.process!.bootId))throw new Error('OWNED_STDIO_MEMBERSHIP_UNKNOWN');
          bound=true;peer.on('data',onData);
          const launch=JSON.stringify({command:options.command,args:[...(options.args??[])],cwd,env:launchEnv,windowsVerbatimArguments:options.windowsVerbatimArguments})+'\n';
          if(Buffer.byteLength(launch)>65536)throw new Error('OWNED_STDIO_LAUNCH_LIMIT');
          peer.write(launch);
          if(buffer.length>end+1)onData(buffer.slice(end+1));
          accept(new OwnedStdioConnection(owner,peer));peer.resume();
        })().catch(()=>{peer.destroy();reject(new Error('OWNED_STDIO_BINDING_FAILED'));});
      };
      peer.on('data',handshake);
    });
    let timer:NodeJS.Timeout|undefined;
    try {
      await new Promise<void>((resolve,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',resolve);});
      server.on('error',()=>reject(new Error('OWNED_STDIO_LISTENER_FAILED')));
      const address=server.address();if(!address||typeof address==='string')throw new Error('OWNED_STDIO_LISTENER_UNKNOWN');
      timer=setTimeout(()=>reject(new Error('OWNED_STDIO_START_DEADLINE')),5000);
      const source=import.meta.url.endsWith('.ts');
      if(owned.request.purpose==='code_write'){
        if(!owned.platform.startStdio||options.windowsVerbatimArguments)throw new Error('OWNED_STDIO_AUTHORIZED_ADAPTER_REQUIRED');
        runtime=await owned.platform.startStdio({...owned.request,env:launchEnv},{port:address.port,token});
      }else runtime=await owned.platform.start({...owned.request,command:process.execPath,args:[...(source?['--import','tsx']:[]),fileURLToPath(new URL(`./supervisor.${source?'ts':'js'}`,import.meta.url))],
        env:{...owned.request.env,VANE_OWNED_STDIO_PORT:String(address.port),VANE_OWNED_STDIO_TOKEN:token}});
      await runtime.release();
      const connection=await connected;
      options.onProcessStarted?.(runtime.starting.process!.pid);
      return connection;
    }catch(error){socket?.destroy();server.close();if(runtime)await runtime.close().catch(()=>{});throw error;}
    finally {if(timer)clearTimeout(timer);}
  }
  send(line:string):Promise<void>{return new Promise((resolve,reject)=>this.socket.write(line,error=>error?reject(new Error('OWNED_STDIO_INPUT_FAILED')):resolve()));}
  close():Promise<void>{return this.closing??=this.stop().catch(error=>{this.closing=undefined;throw error;});}
  private async stop():Promise<void>{
    try {
      if(!this.writerStopped){
        const evidence=await this.runtime.stop({graceMs:0,deadlineMs:5000});
        if(!evidence.writerStopped)throw new Error('OWNED_STOP_UNKNOWN');
        this.writerStopped=true;
      }
    } finally {this.socket.destroy();}
    // Keep the native owner available for another stop attempt after an error.
    await this.runtime.close();
  }
}
