import { access, constants } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AgentDoctor, discoverExecutables, CodexAppServerDriver, type DoctorCandidate } from '@vane/agent-gateway';
const execute = promisify(execFile);
export async function loginPath(): Promise<string> {
  const fallback = [process.env.PATH ?? '', '/opt/homebrew/bin', `${homedir()}/.local/bin`].join(':');
  if (process.platform !== 'darwin') return process.env.PATH ?? '';
  try {
    const { stdout } = await execute(process.env.SHELL ?? '/bin/zsh', ['-ilc', 'printf "%s" "$PATH"'], { timeout: 2000, maxBuffer: 65536 });
    return stdout.trim() ? `${stdout.trim()}:${fallback}` : fallback;
  } catch { return fallback; }
}
interface DoctorLaunch {
  readonly command:string;readonly args:string[];readonly env:NodeJS.ProcessEnv;readonly windowsVerbatimArguments?:boolean;
}
function doctorLaunch(file:string,action:'--version'|'app-server',env:NodeJS.ProcessEnv):DoctorLaunch {
  if(process.platform==='win32'&&/\.(cmd|bat)$/i.test(file)) {
    // Expand the path once through a quoted environment variable; never interpolate it as shell text.
    return {command:env.ComSpec??env.COMSPEC??join(env.SystemRoot??'C:/Windows','System32','cmd.exe'),
      args:['/d','/s','/v:off','/c',`""%VANE_DOCTOR_COMMAND%" "${action}""`],
      env:{...env,VANE_DOCTOR_COMMAND:file},windowsVerbatimArguments:true};
  }
  return {command:file,args:[action],env};
}
export async function diagnose(cwd: string, nativeBinary?: string) {
  const path = await loginPath();
  const env={...process.env};
  if(process.platform==='win32')for(const key of Object.keys(env))if(key.toUpperCase()==='PATH')delete env[key];
  env.PATH=path;
  const doctor = new AgentDoctor({
    discover: command => discoverExecutables(command, { platform: process.platform === 'win32' ? 'win32' : 'posix', searchPath: path,
      ...(process.env.PATHEXT ? { pathExt: process.env.PATHEXT } : {}), isExecutable: async file => { await access(file, constants.X_OK); return true; } }),
    version: async file => {
      const {command,args,...options}=doctorLaunch(file,'--version',env);
      return (await execute(command,args,{...options,windowsHide:true,timeout:2000,maxBuffer:65536})).stdout;
    },
    authenticate: async () => ({ status: 'unknown', guidance: 'Use the installed CLI login command; handshake readiness is shown separately.' }),
    handshake: async file => {
      // Only Codex's documented native handshake is invoked. No prompt or script execution.
      const driver = new CodexAppServerDriver({ ...doctorLaunch(file,'app-server',env), ...(nativeBinary ? { nativeBinary } : {}), timeoutMs: 3000 });
      const session = await driver.startSession({ taskId: 'doctor', runnerId: 'doctor', cwd });
      await driver.closeSession(session);
      return { status: 'ok', guidance: 'Native handshake passed; authentication remains independently unverified.' };
    },
  });
  const candidates: DoctorCandidate[] = [{ command: 'codex', identity: 'codex', capabilities: ['native_handshake'] }];
  return doctor.diagnose(candidates);
}
