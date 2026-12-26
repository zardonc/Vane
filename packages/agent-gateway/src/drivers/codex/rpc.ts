import { StdioTransport, type StdioOptions, type WireMessage } from '../stdio/transport.js';
export class CodexRpc {
  readonly transport: StdioTransport;
  onMessage: (message: WireMessage) => void = () => {};
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;
  constructor(private readonly options: StdioOptions, cwd: string) {
    this.transport = new StdioTransport(options, cwd);
    void this.read().catch(() => this.rejectAll());
    void this.transport.failure.then(() => this.rejectAll());
  }
  private rejectAll(): void { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('transport_failed')); } this.pending.clear(); }
  private async read(): Promise<void> {
    const reader = this.transport.stream.readable.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) return;
        const message = value as WireMessage;
        if (typeof message.method === 'string') { this.onMessage(message); continue; }
        const pending = this.pending.get(message.id as number); if (!pending) continue;
        this.pending.delete(message.id as number); clearTimeout(pending.timer);
        if ('error' in message) pending.reject(new Error('rpc_error')); else pending.resolve(message.result);
      }
    } finally { reader.releaseLock(); }
  }
  request(method: string, params: WireMessage, timeoutMs = this.options.timeoutMs ?? 45_000): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('request_timeout')); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      void this.transport.send({ id, method, params }).catch(() => { clearTimeout(timer); this.pending.delete(id); reject(new Error('transport_failed')); });
    });
  }
}
