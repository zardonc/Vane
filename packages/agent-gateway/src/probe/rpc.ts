import { fork, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';

type Message = Record<string, unknown>;
type Pending = { resolve: (value: Message) => void; reject: (error: Error) => void };

export class RpcPeer {
  readonly messages: Message[] = [];
  readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private nextId = 0;
  private receivedBytes = 0;
  private failure: Error | undefined;
  private readonly events = new EventEmitter();
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(command: string, args: readonly string[], timeoutMs = 5000) {
    if (process.platform === 'win32') {
      this.child = spawn(command, [...args], { windowsHide: true, stdio: 'pipe' });
    } else {
      // Reuse the stdio owner that remains alive after provider exit. Its new
      // process group gives close a live anchor for descendants, never an
      // unowned/recycled provider PID or the caller's process group.
      const source = import.meta.url.endsWith('.ts');
      this.child = fork(fileURLToPath(new URL(`../drivers/stdio/supervisor.${source ? 'ts' : 'js'}`, import.meta.url)), [], {
        silent: true, detached: true, execArgv: source ? ['--import', 'tsx'] : [],
      }) as ChildProcessWithoutNullStreams;
      this.child.on('message', () => this.fail(new Error('child_exited')));
      this.child.send({ command, args: [...args], cwd: process.cwd() }, error => {
        if (error) this.fail(new Error('child_start_failed'));
      });
    }
    this.timer = setTimeout(() => this.fail(new Error('probe_timeout')), timeoutMs);
    this.child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.consume(chunk));
    this.child.stderr.on('data', () => { /* Drain without recording private diagnostics. */ });
    this.child.on('error', () => this.fail(new Error('child_start_failed')));
    this.child.on('close', () => this.fail(new Error('child_exited')));
    this.child.stdin.on('error', () => this.fail(new Error('child_stdin_failed')));
  }

  request(method: string, params: Message): Promise<Message> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  send(message: Message): void {
    this.messages.push({ direction: 'sent', ...message });
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  private consume(chunk: string): void {
    if (this.failure) return;
    this.receivedBytes += Buffer.byteLength(chunk);
    if (this.receivedBytes > 4194304) return this.fail(new Error('recording_limit'));
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (Buffer.byteLength(line) > 262144) return this.fail(new Error('message_too_large'));
      try { this.accept(JSON.parse(line) as Message); }
      catch (error) { return this.fail(new Error(error instanceof Error && error.message === 'recording_limit' ? 'recording_limit' : 'invalid_message')); }
    }
    if (Buffer.byteLength(this.buffer) > 262144) this.fail(new Error('message_too_large'));
  }

  private accept(message: Message): void {
    if (!message || Array.isArray(message) || typeof message !== 'object') throw new Error('invalid_message');
    const response = ('result' in message) !== ('error' in message);
    if (typeof message.method !== 'string' && !(response && 'id' in message)) throw new Error('invalid_message');
    if (this.messages.length >= 4096) throw new Error('recording_limit');
    this.messages.push({ direction: 'received', ...message });
    this.events.emit('message', message);
    if (typeof message.method === 'string') return;
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if ('error' in message) pending.reject(new Error('rpc_error'));
    else pending.resolve(message);
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const pending of this.pending.values()) pending.reject(this.failure);
    this.pending.clear();
    this.events.emit('failure', this.failure);
  }

  waitFor(predicate: (message: Message) => boolean): Promise<Message> {
    const found = this.messages.find((message) => message.direction === 'received' && predicate(message));
    if (found) return Promise.resolve(found);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const cleanup = () => { this.events.off('message', onMessage); this.events.off('failure', onFailure); };
      const onMessage = (message: Message) => { if (predicate(message)) { cleanup(); resolve(message); } };
      const onFailure = (error: Error) => { cleanup(); reject(error); };
      this.events.on('message', onMessage);
      this.events.on('failure', onFailure);
    });
  }

  async close(): Promise<void> {
    clearTimeout(this.timer);
    if (this.closed || !this.child.pid) return;
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      if (process.platform !== 'win32') throw new Error('cleanup_ownership_lost');
      return;
    }
    const closed = once(this.child, 'close');
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(this.child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      await once(killer, 'close');
    } else {
      try { process.kill(-this.child.pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
    await closed;
    this.closed = true;
  }
}
