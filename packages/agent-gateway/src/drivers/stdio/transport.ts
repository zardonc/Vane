import { execFile, fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AnyMessage, Stream } from '@agentclientprotocol/sdk/unstable';
import type { OwnedRuntime, RuntimePlatformPort, RuntimeStart } from '../../runtime/platform.js';
import { OwnedStdioConnection } from './owned.js';

export interface StdioOptions {
  /** Explicit engineering process binding; production code_write is rejected by the port. */
  readonly owned?:{readonly platform:RuntimePlatformPort;readonly request:RuntimeStart};
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  /** Only explicit command-interpreter adapters supply a prequoted command line. */
  readonly windowsVerbatimArguments?: boolean;
  readonly timeoutMs?: number;
  /** Owned supervisor PID, for process-tree acceptance checks; no command/config data. */
  readonly onProcessStarted?: (pid: number) => void;
}
export type WireMessage = Record<string, unknown>;
export function snapshotOptions<T extends StdioOptions>(options: T): T {
  if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60_000)) throw new Error('invalid_timeout');
  return Object.freeze({ ...options, ...(options.args ? { args: Object.freeze([...options.args]) } : {}), ...(options.env ? { env: Object.freeze({ ...options.env }) } : {}),
    ...(options.owned?{owned:Object.freeze({platform:options.owned.platform,request:Object.freeze(structuredClone(options.owned.request))})}:{}) });
}

/** Bounded NDJSON transport. Raw messages exist only in transit, never in logs/history. */
export class StdioTransport {
  readonly stream: Stream;
  get processId():number|undefined{return this.native?.runtime.starting.process?.pid??this.child?.pid;}
  get ownedRuntime():OwnedRuntime|undefined{return this.native?.runtime;}
  readonly failure: Promise<Error>;
  private readonly child?:ReturnType<typeof fork>;
  private native?:OwnedStdioConnection;
  private readonly nativeReady?:Promise<void>;
  private readonly completion: Promise<void>=Promise.resolve();
  private failResolve!: (error: Error) => void;
  private failureValue?: Error;
  private controller!: ReadableStreamDefaultController<AnyMessage>;
  private buffer = '';
  private received = 0;
  private count = 0;
  private closing?: Promise<void>;

  constructor(options: StdioOptions, cwd: string) {
    this.failure = new Promise((resolve) => { this.failResolve = resolve; });
    this.stream = {
      readable: new ReadableStream<AnyMessage>({ start: (controller) => { this.controller = controller; }, cancel: () => this.close() }),
      writable: new WritableStream<AnyMessage>({ write: (message) => this.send(message), close: () => this.close(), abort: () => this.close() }),
    };
    if(options.owned){
      this.nativeReady=OwnedStdioConnection.launch(options,cwd,chunk=>this.consume(chunk),()=>this.fail('owned_provider_exited')).then(connection=>{this.native=connection;});
      void this.nativeReady.catch(()=>this.fail('owned_start_failed'));return;
    }
    const source = import.meta.url.endsWith('.ts');
    this.child = fork(fileURLToPath(new URL(`./supervisor.${source ? 'ts' : 'js'}`, import.meta.url)), [], {
      silent: true, windowsHide: true, detached: process.platform !== 'win32',
      execArgv: source ? ['--import', 'tsx'] : [],
    });
    const child=this.child;
    this.completion = new Promise((resolve) => child.once('close', () => resolve()));
    this.child.stdout!.setEncoding('utf8').on('data', (chunk: string) => this.consume(chunk));
    this.child.stderr!.on('data', () => {});
    this.child.stdin!.on('error', () => this.fail('child_stdin_failed'));
    this.child.on('error', () => this.fail('child_start_failed'));
    this.child.on('close', () => this.fail('child_exited'));
    this.child.on('message', () => this.fail('provider_exited'));
    this.child.send({ command: options.command, args: [...(options.args ?? [])], cwd,
      ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      ...(options.windowsVerbatimArguments!==undefined?{windowsVerbatimArguments:options.windowsVerbatimArguments}:{}) }, (error) => { if (error) this.fail('child_start_failed'); });
    if (this.processId) { try { options.onProcessStarted?.(this.processId); } catch { this.fail('process_observer_failed'); } }
  }
  private consume(chunk: string): void {
    if (this.failureValue || this.closing) return;
    this.received += Buffer.byteLength(chunk);
    if (this.received > 4_194_304) return this.fail('transport_limit');
    this.buffer += chunk;
    let boundary: number;
    while ((boundary = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 1);
      if (Buffer.byteLength(line) > 262_144) return this.fail('message_too_large');
      if (++this.count > 4096) return this.fail('transport_limit');
      try {
        const value: unknown = JSON.parse(line);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return this.fail('invalid_message');
        const message = value as WireMessage;
        const response = ('result' in message) !== ('error' in message);
        if (typeof message.method !== 'string' && !(response && 'id' in message)) return this.fail('invalid_message');
        this.controller.enqueue(message as AnyMessage);
        if ((this.controller.desiredSize ?? 0) < -4096) return this.fail('transport_limit');
      } catch { return this.fail('invalid_message'); }
    }
    if (Buffer.byteLength(this.buffer) > 262_144) this.fail('message_too_large');
  }
  async send(message: unknown): Promise<void> {
    await this.nativeReady;
    if (this.failureValue || this.closing) return Promise.reject(new Error('transport_closed'));
    const line = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(line) > 262_144) return Promise.reject(new Error('message_too_large'));
    if(this.native)return this.native.send(line);
    return new Promise((resolve, reject) => this.child!.stdin!.write(line, (error) => error ? reject(new Error('child_stdin_failed')) : resolve()));
  }
  private fail(reason: string): void {
    if (this.failureValue || this.closing) return;
    this.failureValue = new Error(reason);
    this.failResolve(this.failureValue);
    this.controller.error(this.failureValue);
    if(!this.native||this.native.runtime.current.phase==='running')void this.close().catch(() => {});
  }
  close(): Promise<void> {
    return this.closing ??= this.stop();
  }
  private async stop(): Promise<void> {
    if(this.nativeReady){await this.nativeReady;await this.native!.close();return;}
    const child=this.child!;
    let timer: NodeJS.Timeout | undefined;
    let phase = 'inspect';
    let killExitCode: number | null = null;
    let remainingOwned: number[] = [];
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('cleanup_timeout', {
        cause: { phase, killExitCode, exitCode: child.exitCode, signalCode: child.signalCode,
        remainingOwned: [...remainingOwned] },
    })), 5000); });
    try {
      if (this.processId && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          let inspected = true;
          const owned = await this.windowsTree(this.processId).catch(() => { inspected = false; return [this.processId!]; });
          phase = 'terminate';
          const killer = spawn('taskkill.exe', ['/pid', String(this.processId), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
          await Promise.race([new Promise<void>((resolve, reject) => { killer.once('error', () => reject(new Error('cleanup_failed'))); killer.once('close', (code) => { killExitCode = code; resolve(); }); }), deadline]);
          // taskkill may report failure for descendants that exited concurrently.
          // Its completion is not our child-process close event. Wait for that
          // event and any pending descendant exits within the original deadline.
          phase = 'wait-close';
          await Promise.race([this.completion, deadline]);
          phase = 'verify-owned';
          let inaccessible = false;
          const alive = (pid: number) => {
            try { process.kill(pid, 0); return true; }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
              if ((error as NodeJS.ErrnoException).code === 'EPERM') { inaccessible = true; return true; }
              throw new Error('cleanup_inspection_failed', { cause: error });
            }
          };
          for (;;) {
            inaccessible = false;
            remainingOwned = owned.filter(alive);
            if (!remainingOwned.length) break;
            // Windows can deny OpenProcess during exit. Confirm absence through a
            // fresh OS inventory; EPERM alone never proves a writer has stopped.
            if (inaccessible) {
              const present = await Promise.race([this.windowsProcessIds(), deadline]);
              remainingOwned = remainingOwned.filter(pid => present.has(pid));
              if (!remainingOwned.length) break;
            }
            await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 10)), deadline]);
          }
          if (!inspected) throw new Error('cleanup_inspection_failed');
        } else {
          try { process.kill(-this.processId, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
        await Promise.race([this.completion, deadline]);
      }
      if (!this.failureValue) { this.failureValue = new Error('transport_closed'); this.failResolve(this.failureValue); this.controller.error(this.failureValue); }
    } finally { clearTimeout(timer); }
  }
  private async windowsProcessIds(): Promise<ReadonlySet<number>> {
    try {
      const { stdout, stderr } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference = "Stop"; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object -ExpandProperty ProcessId)'],
      { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 });
      if (stderr.trim()) throw new Error();
      const rows: unknown = JSON.parse(stdout);
      if (!Array.isArray(rows) || rows.some(pid => !Number.isSafeInteger(pid) || pid < 0)) throw new Error();
      return new Set(rows as number[]);
    } catch { throw new Error('cleanup_inspection_failed'); }
  }
  private async windowsTree(root: number): Promise<number[]> {
    try {
      const { stdout, stderr } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$ErrorActionPreference = "Stop"; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId)'], { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 });
      if (stderr.trim()) throw new Error();
      const rows = JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number }[];
      const owned = new Set([root]);
      for (let changed = true; changed;) {
        changed = false;
        for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)) { owned.add(row.ProcessId); changed = true; }
      }
      return [...owned];
    } catch { throw new Error('cleanup_inspection_failed'); }
  }
}
