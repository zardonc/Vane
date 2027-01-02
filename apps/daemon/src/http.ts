import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Principal } from './auth.js';

export interface RequestContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly method: string;
  readonly principal: Principal;
}
export type RouteHandler = (context: RequestContext) => Promise<boolean>;

export async function body(request: IncomingMessage): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of request) { const bytes = Buffer.from(chunk as Uint8Array); size += bytes.length; if (size > 65536) throw new Error('REQUEST_TOO_LARGE'); chunks.push(bytes); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
export function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value));
}
export function requestError(response:ServerResponse,error:unknown):void {
  if(response.headersSent){response.end();return;}
  const code=error instanceof Error?error.message:'';
  if(/^(WORKSPACE|DELIVERY)_[A-Z_]+$/.test(code)){json(response,409,{error:code});return;}
  const safe=/^(UNAUTHORIZED|FORBIDDEN(?:_ORIGIN)?|PROJECT_NOT_FOUND|NOT_FOUND|METHOD_NOT_ALLOWED|REQUEST_TOO_LARGE|CONTEXT_CHANGED_RETRY|DAEMON_UNAVAILABLE|MOUNT_CHANGED_RETRY)$/.test(code)?code:'INVALID_REQUEST';
  json(response,safe==='UNAUTHORIZED'?401:safe.startsWith('FORBIDDEN')?403:safe.endsWith('NOT_FOUND')?404:400,{error:safe});
}

export function serveStatic(response:ServerResponse,url:URL,method:string,directory:string|undefined):boolean {
  if (method === 'GET' && directory && (url.pathname === '/' || /^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname))) {
    const file = join(directory, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    response.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws://127.0.0.1:*; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'" });
    response.end(readFileSync(file)); return true;
  }

  return false;
}
