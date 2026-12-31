import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { stdioLaunchDigest } from '../../runtime/stdio-launch.js';
// Remain alive after provider exit so the owner can kill this entire process tree.
const keepAlive = setInterval(() => {}, 60_000);
if(process.env.VANE_OWNED_STDIO_PORT){
  const port=Number(process.env.VANE_OWNED_STDIO_PORT);const token=process.env.VANE_OWNED_STDIO_TOKEN;
  const expectedLaunch=process.env.VANE_OWNED_STDIO_LAUNCH_SHA256;
  delete process.env.VANE_OWNED_STDIO_PORT;delete process.env.VANE_OWNED_STDIO_TOKEN;
  delete process.env.VANE_OWNED_STDIO_LAUNCH_SHA256;
  if(!Number.isSafeInteger(port)||port<1||port>65535||!token)throw new Error('owned_stdio_configuration_missing');
  const channel=createConnection({host:'127.0.0.1',port},()=>channel.write(JSON.stringify({pid:process.pid,token})+'\n'));
  channel.setEncoding('utf8');let buffer='';
  const launch=(chunk:string)=>{
    buffer+=chunk;if(Buffer.byteLength(buffer)>65536){channel.destroy();return;}
    const end=buffer.indexOf('\n');if(end<0)return;
    channel.off('data',launch);
    try {
      const input=JSON.parse(buffer.slice(0,end)) as {command:string;args:string[];cwd:string;env:NodeJS.ProcessEnv;windowsVerbatimArguments?:boolean};
      if(expectedLaunch&&(!Array.isArray(input.args)||input.windowsVerbatimArguments
        ||stdioLaunchDigest(input.command,input.args,input.cwd,input.env)!==expectedLaunch))throw new Error('owned_stdio_launch_changed');
      const child=spawn(input.command,input.args,{cwd:input.cwd,env:input.env,windowsHide:true,stdio:'pipe',...(input.windowsVerbatimArguments!==undefined?{windowsVerbatimArguments:input.windowsVerbatimArguments}:{})});
      child.stdout.pipe(channel,{end:false});child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
      child.on('error',()=>channel.destroy());
      if(buffer.length>end+1)child.stdin.write(buffer.slice(end+1));
      channel.pipe(child.stdin);
    }catch {channel.destroy();}
  };
  channel.on('data',launch);channel.on('error',()=>process.exit(1));channel.on('close',()=>process.exit(0));
}else process.on('message', (input: { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv; windowsVerbatimArguments?:boolean }) => {
  const child = spawn(input.command, input.args, { cwd: input.cwd, env: input.env ?? process.env, windowsHide: true, stdio: 'pipe',
    ...(input.windowsVerbatimArguments!==undefined?{windowsVerbatimArguments:input.windowsVerbatimArguments}:{}) });
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.on('data', () => {});
  child.stdin.on('error', () => {});
  child.on('error', () => process.send?.({ type: 'provider_failed' }));
  child.on('close', () => process.send?.({ type: 'provider_exited' }));
});
process.on('disconnect', () => { clearInterval(keepAlive); process.exit(0); });
