import { spawn } from 'node:child_process';
// Remain alive after provider exit so the owner can kill this entire process tree.
const keepAlive = setInterval(() => {}, 60_000);
process.on('message', (input: { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv; windowsVerbatimArguments?:boolean }) => {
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
