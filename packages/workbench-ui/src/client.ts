export interface Project { readonly id: string; readonly name: string; readonly cwd: string }
export interface KnowledgeHit { readonly document: { readonly key: readonly [string,string]; readonly source: string; readonly body: string }; readonly match: string; readonly freshness: { readonly state: string }; readonly exclusionReasons: readonly string[] }
export interface MountPreview {
  readonly snapshot: {readonly packId:string;readonly sha256:string}; readonly requiresConfirmation:boolean;
  readonly added:readonly string[];readonly changed:readonly string[];readonly removed:readonly string[];
  readonly dependencyNotices:readonly string[];
}
export interface ContextPreview {
  readonly entries: readonly { readonly id:string;readonly tier:number;readonly kind:string;readonly selected:boolean;readonly reasons:readonly string[];readonly bytes:number;readonly tokens:null;readonly key?:readonly [string,string];readonly level?:string }[];
  readonly tiers: readonly {readonly tier:number;readonly bytes:number;readonly tokens:null;readonly sha256:string;readonly text:string;readonly budgetBytes:number|null}[];
  readonly stableSha256:string;readonly vaneSha256:string;
  readonly actual:{readonly cwd:string;readonly baseline:string|null};
  readonly facts: readonly {readonly id:string;readonly level:string;readonly state:string;readonly value:string;readonly sources:readonly {readonly path:string;readonly sha256:string}[]}[];
  readonly anchorIndex:readonly {readonly path:string;readonly key:readonly [string,string];readonly lines:readonly [number,number];readonly state:string}[];
  readonly warnings:readonly string[];
  readonly visibility:{readonly driverInput:string;readonly providerInput:string;readonly cacheInputTokens:null;readonly cacheReadTokens:null};
}
export interface WorkbenchClient {
  request<T>(path: string, body?: unknown): Promise<T>;
  subscribe(listener: (state: 'connected'|'reconnecting'|'updated') => void): () => void;
}
/** Credentials stay in memory and WS subprotocols, never URL query/log/history. */
export function createWorkbenchClient(origin: string, token: string): WorkbenchClient {
  const address = new URL(origin);
  if (address.hostname !== '127.0.0.1' || address.protocol !== 'http:' || address.username || address.password) throw new Error('Loopback daemon required');
  return {
    async request<T>(path: string, body?: unknown): Promise<T> {
      const target=new URL(path,address);if(target.origin!==address.origin)throw new Error('Loopback daemon required');
      const response = await fetch(target, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
      if (!response.ok) { const value = await response.json() as { error?: string }; throw new Error(value.error ?? 'Daemon request failed'); }
      return response.json() as Promise<T>;
    },
    subscribe(listener) {
      let stopped = false, timer: ReturnType<typeof setTimeout> | undefined, socket: WebSocket;
      const connect = () => {
        socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', ['vane', `vane-auth.${token}`]);
        socket.onopen = () => listener('connected'); socket.onmessage = () => listener('updated');
        socket.onclose = () => { if (!stopped) { listener('reconnecting'); timer = setTimeout(connect, 1000); } };
      };
      connect(); return () => { stopped = true; clearTimeout(timer); socket.close(); };
    },
  };
}
