import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { bearer, boundary, type Credentials, type SessionScope } from './auth.js';

interface ConnectionState {
  readonly origin: () => string;
  readonly instanceId: string;
  readonly closing: () => boolean;
  readonly activity: () => void;
}
export class UiConnections {
  private readonly sockets = new Map<WebSocket, {alive: boolean; management: boolean}>();
  private readonly ws = new WebSocketServer({noServer: true, maxPayload: 65536, handleProtocols: protocols => protocols.has('vane') ? 'vane' : false});
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  constructor(private readonly credentials: Credentials,
    private readonly checkScope: (scope: SessionScope) => void, private readonly state: ConnectionState) {}
  managementCount(): number { return [...this.sockets.values()].filter(socket => socket.management).length; }
  notify(): void {
    for (const [socket, state] of this.sockets) {
      if (state.management && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'projects_changed'}));
    }
  }
  attach(server: Server): void {
    server.on('upgrade', (request, socket, head) => {
      try {
        if (this.state.closing()) throw new Error('DAEMON_UNAVAILABLE');
        boundary(request, this.state.origin());
        if (request.url !== '/ws') throw new Error('FORBIDDEN');
        const protocols = request.headers['sec-websocket-protocol']?.split(',').map(protocol => protocol.trim()) ?? [];
        const token = request.headers.authorization ? bearer(request) : protocols.find(protocol => protocol.startsWith('vane-auth.'))?.slice(10) ?? '';
        const principal = this.credentials.authenticate(token);
        if (principal.kind === 'session') this.checkScope(principal.scope);
        this.ws.handleUpgrade(request, socket, head, connection => {
          this.sockets.set(connection, {alive: true, management: principal.kind === 'management'}); this.state.activity();
          connection.on('error', () => {});
          connection.on('pong', () => { const current = this.sockets.get(connection); if (current) current.alive = true; });
          connection.on('close', () => { this.sockets.delete(connection); this.state.activity(); });
          connection.send(JSON.stringify({type: 'connected', instanceId: this.state.instanceId}));
        });
      } catch (error) {
        const status = error instanceof Error && error.message === 'DAEMON_UNAVAILABLE' ? '503 Service Unavailable' : '401 Unauthorized';
        socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      }
    });
    this.heartbeat = setInterval(() => {
      for (const [socket, state] of this.sockets) {
        if (!state.alive) { socket.terminate(); continue; }
        state.alive = false; socket.ping();
      }
    }, 1000);
  }
  close(): void {
    clearInterval(this.heartbeat);
    for (const socket of this.sockets.keys()) socket.terminate();
    this.ws.close();
  }
}
