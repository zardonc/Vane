import { execFile, fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AnyMessage, Stream } from '@agentclientprotocol/sdk/unstable';
import type { OwnedRuntime, RuntimePlatformPort, RuntimeStart } from '../../runtime/platform.js';
import { OwnedStdioConnection } from './owned.js';

export interface StdioOptions {
  /** The actual provider is bound to this runtime. Code writes require the platform's trusted dispatch callback. */
  readonly owned?:{readonly platform:RuntimePlatformPort;readonly request:RuntimeStart};
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  /** Only explicit command-interpreter adapters supply a prequoted command line. */
  readonly windowsVerbatimArguments?: boolean;
  readonly timeoutMs?: number;
  /** Owned supervisor PID, for process-tree acceptance checks; no command/config data. */
  readonly onProcessStarted?: (pid: number) => void;
  /** Optional explicit vane-mcp executable path for native Windows process inspection/termination. */
  readonly nativeBinary?: string;
}
export type WireMessage = Record<string, unknown>;
export function snapshotOptions<T extends StdioOptions>(options: T): T {
  if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60_000)) throw new Error('invalid_timeout');
  if (options.nativeBinary !== undefined && !options.nativeBinary.trim()) throw new Error('invalid_native_binary');
  return Object.freeze({ ...options, ...(options.args ? { args: Object.freeze([...options.args]) } : {}), ...(options.env ? { env: Object.freeze({ ...options.env }) } : {}),
    ...(options.owned?{owned:Object.freeze({platform:options.owned.platform,request:Object.freeze(structuredClone(options.owned.request))})}:{}) });
}

// Batch requests queued in the same turn. Once OS collection has started, a
// later close or verification needs a newer snapshot, even before this one ends.
const activeWindowsInventories = new Map<string, { started: boolean; result: Promise<unknown> }>();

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
  private closing: Promise<void> | undefined;
  private closeStarted = false;
  private windowsOwned?: number[];
  private windowsBirths?: Map<number, string>;
  private windowsCapturedRoot: number | undefined;
  private windowsTerminationUncertain = false;
  private windowsInspectionPending = false;
  private readonly nativeBinary?: string;

  constructor(options: StdioOptions, cwd: string) {
    if (options.nativeBinary !== undefined) this.nativeBinary = options.nativeBinary;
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
    if (this.failureValue || this.closeStarted) return;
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
    if (this.failureValue || this.closeStarted) return Promise.reject(new Error('transport_closed'));
    const line = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(line) > 262_144) return Promise.reject(new Error('message_too_large'));
    if(this.native)return this.native.send(line);
    return new Promise((resolve, reject) => this.child!.stdin!.write(line, (error) => error ? reject(new Error('child_stdin_failed')) : resolve()));
  }
  private fail(reason: string): void {
    if (this.failureValue || this.closeStarted) return;
    this.failureValue = new Error(reason);
    this.failResolve(this.failureValue);
    this.controller.error(this.failureValue);
    if(!this.native||this.native.runtime.current.phase==='running')void this.close().catch(() => {});
  }
  close(): Promise<void> {
    this.closeStarted = true;
    return this.closing ??= this.stop().catch(error => { this.closing = undefined; throw error; });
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
      if (this.windowsInspectionPending && (child.exitCode !== null || child.signalCode !== null)) {
        throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'ownership_lost_before_capture' } });
      }
      if (process.platform === 'win32' && this.windowsTerminationUncertain
        && (child.exitCode !== null || child.signalCode !== null)) {
        // An interrupted traversal can lose descendants born after capture.
        // Absence of the old cohort cannot establish their physical stop.
        throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'ownership_lost_during_termination' } });
      }
      if (this.processId && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          // Do not destroy the root before an inventory succeeds: otherwise a
          // retry could no longer discover its orphaned descendants.
          this.windowsInspectionPending = true;
          const owned = await Promise.race([this.windowsTree(this.processId), deadline]);
          if (this.windowsCapturedRoot !== this.processId || !this.windowsBirths?.has(this.processId)
            || child.exitCode !== null || child.signalCode !== null) {
            throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'ownership_lost_before_capture' } });
          }
          this.windowsOwned = [...new Set([...(this.windowsOwned ?? []), ...owned])];
          this.windowsInspectionPending = false;
          // Recapture under the same live supervisor restores the full tree
          // after an earlier failure before that supervisor was terminated.
          this.windowsTerminationUncertain = false;
          phase = 'terminate';
          await Promise.race([this.terminateWindowsOwned(owned).then(() => { killExitCode = 0; }), deadline]);
          // Termination is not our child-process close event. Wait for that
          // event and pending descendant exits within the original deadline.
          phase = 'wait-close';
          await Promise.race([this.completion, deadline]);
        } else {
          try { process.kill(-this.processId, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
        await Promise.race([this.completion, deadline]);
      }
      if (process.platform === 'win32' && this.windowsOwned
        && (child.exitCode !== null || child.signalCode !== null) && killExitCode === null) {
        // A partial earlier stop may have exited the root while leaving a
        // captured generation alive. Retry those identities, not the reused PID.
        phase = 'terminate-retained';
        await Promise.race([this.terminateWindowsOwned(this.windowsOwned).then(() => { killExitCode = 0; }), deadline]);
        await Promise.race([this.completion, deadline]);
      }
      if (process.platform === 'win32' && this.windowsOwned) {
          // Retain this cohort across failed attempts, even after the root exits.
          phase = 'verify-owned';
          const alive = (pid: number) => {
            try { process.kill(pid, 0); return true; }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
              if ((error as NodeJS.ErrnoException).code === 'EPERM') return true;
              throw new Error('cleanup_inspection_failed', { cause: error });
            }
          };
          for (;;) {
            remainingOwned = this.windowsOwned.filter(alive);
            if (!remainingOwned.length) break;
            // A successful or inaccessible signal-0 probe is not an exit proof.
            // Confirm the captured cohort through a fresh OS inventory before
            // retaining its stop fence; present or unknown PIDs remain blocked.
            const present = await Promise.race([this.windowsProcessIds(remainingOwned), deadline]);
            remainingOwned = remainingOwned.filter(pid => present.has(pid));
            if (!remainingOwned.length) break;
            await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 10)), deadline]);
          }
      }
      if (!this.failureValue) { this.failureValue = new Error('transport_closed'); this.failResolve(this.failureValue); this.controller.error(this.failureValue); }
    } finally { clearTimeout(timer); }
  }
  private async windowsProcessIds(ids: number | readonly number[] = process.pid): Promise<ReadonlySet<number>> {
    const rows = await this.windowsInventory('ids', typeof ids === 'number' ? [ids] : ids);
    const births = this.readWindowsBirths(rows, 'ids');
    return new Set([...births].filter(([pid, birth]) => !this.windowsBirths?.has(pid)
      || this.windowsBirths.get(pid) === birth).map(([pid]) => pid));
  }
  private async windowsTree(root: number): Promise<number[]> {
    this.windowsCapturedRoot = undefined;
    const rows = await this.windowsInventory('tree', [root]);
    const births = this.readWindowsBirths(rows, 'tree');
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object'
      || !Number.isSafeInteger(row.ParentProcessId) || row.ParentProcessId < 0)) {
      throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'shape' } });
    }
    // A successful empty inventory is distinct from an inspection failure,
    // but stop() requires a captured root identity before any termination.
    if (!rows.length) return [root];
    if (!births.has(root)) throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'missing_root' } });
    const owned = new Set([root]);
    for (let changed = true; changed;) {
      changed = false;
      for (const row of rows) if (owned.has(row.ParentProcessId) && !owned.has(row.ProcessId)
        && BigInt(births.get(row.ProcessId)!) >= BigInt(births.get(row.ParentProcessId)!)) { owned.add(row.ProcessId); changed = true; }
    }
    for (const pid of owned) if (this.windowsBirths?.has(pid) && this.windowsBirths.get(pid) !== births.get(pid)) {
      throw new Error('cleanup_inspection_failed', { cause: { inventory: 'tree', reason: 'generation_changed' } });
    }
    this.windowsBirths ??= new Map();
    for (const pid of owned) this.windowsBirths.set(pid, births.get(pid)!);
    this.windowsCapturedRoot = root;
    return [...owned];
  }
  private readWindowsBirths(rows: unknown, inventory: 'tree' | 'ids'): Map<number, string> {
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object'
      || !Number.isSafeInteger(row.ProcessId) || row.ProcessId < 1
      || typeof row.CreationTicks !== 'string' || !/^[1-9]\d*$/.test(row.CreationTicks))) {
      throw new Error('cleanup_inspection_failed', { cause: { inventory, reason: 'identity' } });
    }
    const births = new Map<number, string>();
    for (const row of rows) {
      if (births.has(row.ProcessId) && births.get(row.ProcessId) !== row.CreationTicks) {
        throw new Error('cleanup_inspection_failed', { cause: { inventory, reason: 'generation_changed' } });
      }
      births.set(row.ProcessId, row.CreationTicks);
    }
    return births;
  }
  private windowsProcessHelper(): string | undefined {
    if (this.nativeBinary !== undefined) return this.nativeBinary;
    if (process.env.VANE_NATIVE_BINARY) return process.env.VANE_NATIVE_BINARY;
    const candidate = fileURLToPath(new URL('../../../../../target/debug/vane-mcp.exe', import.meta.url));
    return existsSync(candidate) ? candidate : undefined;
  }
  private async terminateWindowsOwned(ids: readonly number[]): Promise<void> {
    // Bind a process handle before checking its birth. Kill() reuses that
    // handle, so a concurrent PID replacement cannot become the target.
    // Kill(true) stops each parent before discovering its descendants, checking
    // their births through pinned handles, including children born after capture.
    const specs = ids.map(pid => {
      const birth = this.windowsBirths?.get(pid);
      if (!birth) throw new Error('cleanup_inspection_failed');
      return { pid, birth };
    });
    const previouslyUncertain = this.windowsTerminationUncertain;
    // Set before starting OS work, including races with the stop deadline.
    // Only acknowledged traversal completion can restore previous certainty.
    this.windowsTerminationUncertain = true;
    try {
      const helper = this.windowsProcessHelper();
      const { stderr } = helper
        ? await promisify(execFile)(helper, ['process', 'terminate', ...specs.map(({ pid, birth }) => `${pid}:${birth}`)],
          { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 })
        : await (() => {
          const members = specs.map(({ pid, birth }) => `@{Id=${pid};Birth=[long]${birth}}`).join(',');
          return promisify(execFile)('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
            `$ErrorActionPreference='Stop'; $handles=@(); try { foreach ($member in @(${members})) { `
            + `$p=$null; try { $p=[Diagnostics.Process]::GetProcessById($member.Id) } `
            + `catch { if ($_.Exception.GetBaseException() -is [ArgumentException]) { continue }; throw }; `
            + `try { $null=$p.SafeHandle; if ($p.HasExited) { $p.Dispose(); continue }; `
            + `$ticks=$p.StartTime.ToUniversalTime().Ticks; `
            + `if (($ticks-($ticks % 10)) -ne $member.Birth) { $p.Dispose(); continue }; $handles+=$p `
            + `} catch { $p.Dispose(); throw } }; foreach ($p in $handles) { if (!$p.HasExited) { $p.Kill($true) } } `
            // A handled missing-process exception can leave PowerShell's last
            // command status false. Acknowledge only a completed traversal.
            + `} finally { foreach ($p in $handles) { $p.Dispose() } }; exit 0`],
          { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 });
        })();
      if (stderr.trim()) throw new Error('cleanup_failed');
      this.windowsTerminationUncertain = previouslyUncertain;
    } catch {
      throw new Error('cleanup_failed');
    }
  }
  private windowsInventory(inventory: 'ids' | 'tree', ids: readonly number[]): Promise<unknown> {
    const key = `${inventory}:${[...ids].sort((a, b) => a - b).join(',')}`;
    const active = activeWindowsInventories.get(key);
    if (active && !active.started) return active.result;
    const query: { started: boolean; result: Promise<unknown> } = { started: false,
      result: Promise.resolve().then(() => { query.started = true; return this.queryWindowsInventory(inventory, ids); }) };
    query.result = query.result.finally(() => { if (activeWindowsInventories.get(key) === query) activeWindowsInventories.delete(key); });
    activeWindowsInventories.set(key, query);
    return query.result;
  }
  private async queryWindowsInventory(inventory: 'ids' | 'tree', ids: readonly number[]): Promise<unknown> {
    const started = performance.now();
    let reason = 'query';
    try {
      if (!ids.length || ids.some(pid => !Number.isSafeInteger(pid) || pid < 1)) throw new Error();
      const helper = this.windowsProcessHelper();
      const { stdout, stderr } = await (helper
        ? (() => {
          if (inventory === 'tree' && ids.length !== 1) throw new Error();
          return promisify(execFile)(helper, ['process', inventory, ...ids.map(String)],
            { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 });
        })()
        : (() => {
          // Enumerate only the captured cohort. A full Win32_Process scan also
          // fetches unrelated providers and can exhaust the fixed CIM deadline.
          // Discover each generation before killing the still-live supervisor;
          // this is a new OS query on every inspection, never a retained snapshot.
          const projection = `ProcessId,ParentProcessId,@{Name='CreationTicks';Expression={ if ($null -ne $_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks.ToString() } }}`;
          const filter = ids.map(pid => `ProcessId=${pid}`).join(' OR ');
          const collect = inventory === 'ids'
            ? `Get-CimInstance Win32_Process -Filter '${filter}' | Select-Object ${projection} | Select-Object ProcessId,CreationTicks`
            : `$pending=@(${ids.join(',')}); $seen=@{}; $rows=@(); while ($pending.Count -gt 0) { `
              + `$filter=($pending | ForEach-Object { 'ProcessId='+$_+' OR ParentProcessId='+$_ }) -join ' OR '; `
              + `$found=@(Get-CimInstance Win32_Process -Filter $filter | Select-Object ${projection}); $pending=@(); `
              + `foreach ($row in $found) { if ($seen.ContainsKey($row.ProcessId) -and $seen[$row.ProcessId] -ne $row.CreationTicks) { throw 'generation_changed' } }; `
              + `foreach ($row in $found) { if (@(${ids.join(',')}) -contains $row.ProcessId) { $seen[$row.ProcessId]=$row.CreationTicks } }; `
              + `foreach ($row in $found) { if (!$row.CreationTicks) { throw 'missing_identity' }; `
              + `if (!($rows.ProcessId -contains $row.ProcessId) -and ($seen.ContainsKey($row.ProcessId) `
              + `-or ($seen.ContainsKey($row.ParentProcessId) -and [long]$row.CreationTicks -ge [long]$seen[$row.ParentProcessId]))) { `
              + `$seen[$row.ProcessId]=$row.CreationTicks; $rows+=$row; $pending+=$row.ProcessId } } }; $rows`;
          return promisify(execFile)('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
            `$ErrorActionPreference = "Stop"; ConvertTo-Json -Compress -InputObject @(${collect})`],
          { windowsHide: true, timeout: 2500, maxBuffer: 1_048_576 });
        })());
      reason = 'stderr';
      if (stderr.trim()) throw new Error();
      reason = 'json';
      return JSON.parse(stdout);
    } catch (error) {
      const failure = error as { killed?: boolean; code?: string | number };
      // Preserve diagnostic categories and timing, never subprocess messages,
      // command lines, environment, stderr or raw inventory content.
      const code = typeof failure.code === 'number' || ['ENOENT', 'EACCES', 'EPERM', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(String(failure.code)) ? failure.code : undefined;
      // eslint-disable-next-line preserve-caught-error -- Raw subprocess errors expose command lines and environment; retain only safe metadata.
      throw new Error('cleanup_inspection_failed', { cause: { inventory,
        reason: reason === 'query' && failure.killed && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'timeout' : reason,
        elapsedMs: Math.round(performance.now() - started), ...(code !== undefined ? { code } : {}) } });
    }
  }
}
