import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
export interface SessionScope {
  readonly projectId: string; readonly taskId: string; readonly runId: string;
  readonly role: 'Worker' | 'Librarian'; readonly accessMode: 'read_only'; readonly workspaceId: string;
}
export type Principal = { readonly kind: 'management' } | { readonly kind: 'session'; readonly scope: SessionScope };
export const newToken = () => randomBytes(32).toString('base64url');
export class Credentials {
  readonly management = newToken();
  private readonly sessions = new Map<string, SessionScope>();
  issue(scope: SessionScope): string { const token = newToken(); this.sessions.set(token, Object.freeze({ ...scope })); return token; }
  update(token:string,scope:SessionScope):void {if(!this.sessions.has(token))throw new Error('UNAUTHORIZED');this.sessions.set(token,Object.freeze({...scope}));}
  authenticate(token: string): Principal {
    const a = Buffer.from(token), b = Buffer.from(this.management);
    if (a.length === b.length && timingSafeEqual(a, b)) return { kind: 'management' };
    const scope = this.sessions.get(token);
    if (scope) return { kind: 'session', scope };
    throw new Error('UNAUTHORIZED');
  }
  managementOnly(principal: Principal): void { if (principal.kind !== 'management') throw new Error('FORBIDDEN'); }
}
export function boundary(request: IncomingMessage, origin: string): void {
  const url = new URL(origin);
  if (request.headers.host !== url.host || (request.headers.origin !== undefined && request.headers.origin !== origin)) throw new Error('FORBIDDEN_ORIGIN');
}
export function bearer(request: IncomingMessage): string {
  const value = request.headers.authorization;
  if (!value?.startsWith('Bearer ') || value.length > 256) throw new Error('UNAUTHORIZED');
  return value.slice(7);
}
