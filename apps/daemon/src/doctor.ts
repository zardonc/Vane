import { access, constants } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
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
export async function diagnose(cwd: string) {
  const path = await loginPath();
  const doctor = new AgentDoctor({
    discover: command => discoverExecutables(command, { platform: process.platform === 'win32' ? 'win32' : 'posix', searchPath: path,
      ...(process.env.PATHEXT ? { pathExt: process.env.PATHEXT } : {}), isExecutable: async file => { await access(file, constants.X_OK); return true; } }),
    version: async file => (await execute(file, ['--version'], { windowsHide: true, timeout: 2000, maxBuffer: 65536 })).stdout,
    authenticate: async () => ({ status: 'unknown', guidance: 'Use the installed CLI login command; handshake readiness is shown separately.' }),
    handshake: async file => {
      // Only Codex's documented native handshake is invoked. No prompt or script execution.
      const driver = new CodexAppServerDriver({ command: file, args: ['app-server'], timeoutMs: 3000 });
      const session = await driver.startSession({ taskId: 'doctor', runnerId: 'doctor', cwd });
      await driver.closeSession(session);
      return { status: 'ok', guidance: 'Native handshake passed; authentication remains independently unverified.' };
    },
  });
  const candidates: DoctorCandidate[] = [{ command: 'codex', identity: 'codex', capabilities: ['native_handshake'] }];
  return doctor.diagnose(candidates);
}
