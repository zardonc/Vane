import { z } from 'zod';
import type { RunnerRegistry } from '@vane/orchestrator';
import type { Credentials } from './auth.js';
import { body, json, type RouteHandler } from './http.js';

const runnerSchema = z.object({
  id: z.string().min(1), name: z.string().min(1), driverType: z.enum(['replay', 'codex_app_server', 'acp']),
  command: z.array(z.string()).default([]), maxConcurrency: z.number().int().min(1).max(32).default(1),
  contextPolicy: z.object({contextWindowTokens: z.number().int().min(1), maxSessionTurns: z.number().int().min(1).optional()}).strict(),
}).strict();
export function createRunnerRoutes(registry: RunnerRegistry, credentials: Credentials): RouteHandler {
  return async ({request, response, url, method, principal}) => {
    if (url.pathname !== '/api/runners') return false;
    credentials.managementOnly(principal);
    if (method === 'GET') { json(response, 200, registry.list()); return true; }
    if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
    const input = runnerSchema.parse(await body(request));
    json(response, 201, registry.create({...input, contextPolicy: {
      contextWindowTokens: input.contextPolicy.contextWindowTokens,
      maxSessionTurns: input.contextPolicy.maxSessionTurns ?? 20,
    }}));
    return true;
  };
}
