export type {ContextPreview} from '@vane/daemon/protocol';
export type {TaskView,KnowledgeProposal,ExecutionIdentity} from '@vane/daemon/protocol';
export type {WorkspaceRecord} from '@vane/daemon/protocol';
import {parseDaemonOrigin} from '@vane/daemon/origin';
export interface Project { readonly id: string; readonly name: string; readonly cwd: string }
export interface KnowledgeHit { readonly document: { readonly key: readonly [string,string]; readonly source: string; readonly body: string }; readonly match: string; readonly freshness: { readonly state: string }; readonly exclusionReasons: readonly string[] }
export interface MountPreview {
  readonly snapshot: {readonly packId:string;readonly sha256:string}; readonly requiresConfirmation:boolean;
  readonly added:readonly string[];readonly changed:readonly string[];readonly removed:readonly string[];
  readonly dependencyNotices:readonly string[];
}
export interface WorkbenchClient {
  request<T>(path: string, body?: unknown): Promise<T>;
  subscribe(listener: (state: 'connected'|'reconnecting'|'updated') => void): () => void;
}
/** Credentials stay in memory and WS subprotocols, never URL query/log/history. */
export function createWorkbenchClient(inputOrigin: string, token: string): WorkbenchClient {
  const origin=parseDaemonOrigin(inputOrigin);
  const address = new URL(origin);
  return {
    async request<T>(path: string, body?: unknown): Promise<T> {
      const target=new URL(path,address);if(target.origin!==address.origin)throw new Error('Loopback daemon required');
      const response = await fetch(target, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(/\/(freeze|verify|recycle)$/.test(path)?60000:15000) });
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
