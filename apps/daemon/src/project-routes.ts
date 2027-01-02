import { z } from 'zod';
import { discoverProject } from '@vane/knowledge-factory';
import type { ProposalService } from '@vane/orchestrator';
import type { Credentials, Principal } from './auth.js';
import type { Projects } from './projects.js';
import { diagnose } from './doctor.js';
import { previewContext } from './context.js';
import type { ExecutionObservation } from './execution-evidence.js';
import { body, json, type RouteHandler } from './http.js';

const openSchema = z.object({
  cwd: z.string().min(1), packs: z.array(z.object({
    packId: z.string().min(1), directory: z.string().min(1), anchorDirectory: z.string().min(1).optional(),
    sourceBinding: z.enum(['project', 'shared']).optional(),
  }).strict()).max(32).default([]),
}).strict();
interface ProjectAccess {
  readonly credentials: Credentials;
  readonly projectAccess: (principal: Principal, projectId: string, args?: Record<string, unknown>) => void;
  readonly sourceCwd: (principal: Principal, projectId: string) => string;
}
interface ProjectQueries {
  readonly invoke: (principal: Principal, name: string, args: Record<string, unknown>) => Promise<unknown>;
  readonly observations: (projectId: string, cwd: string) => readonly ExecutionObservation[];
  readonly notify: () => void;
}
export function createProjectRoutes(projects: Projects, proposals: ProposalService,
  {credentials, projectAccess, sourceCwd}: ProjectAccess, {invoke, observations, notify}: ProjectQueries,
  nativeBinary?: string): RouteHandler {
  return async ({request, response, url, method, principal}) => {
    if (url.pathname === '/api/projects' && method === 'GET') {
      json(response, 200, principal.kind === 'management' ? projects.store.listProjects() : [projects.require(principal.scope.projectId)]);
      return true;
    }
    if (url.pathname === '/api/projects' && method === 'POST') {
      credentials.managementOnly(principal);
      const input = openSchema.parse(await body(request));
      json(response, 201, await projects.open(input.cwd, input.packs)); notify(); return true;
    }
    const route = /^\/api\/projects\/([^/]+)\/(preflight|doctor|search|facts|context|mounts|approvals)$/.exec(url.pathname);
    if (!route) return false;
    const projectId = decodeURIComponent(route[1]!);
    projectAccess(principal, projectId, Object.fromEntries(url.searchParams));
    const project = projects.require(projectId), cwd = sourceCwd(principal, projectId);
    switch (route[2]) {
      case 'approvals':
        credentials.managementOnly(principal); json(response, 200, proposals.list(projectId)); return true;
      case 'mounts': {
        credentials.managementOnly(principal);
        if (method === 'GET') json(response, 200, projects.previewMounts(projectId));
        else if (method === 'POST') {
          const input = z.object({packId: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await body(request));
          json(response, 200, projects.confirmMount(projectId, input.packId, input.sha256)); notify();
        } else throw new Error('METHOD_NOT_ALLOWED');
        return true;
      }
      case 'context':
        if (method === 'POST') {
          const input = await body(request);
          if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_REQUEST');
          projectAccess(principal, projectId, input as Record<string, unknown>);
          json(response, 200, await previewContext(projects.index(projectId, cwd), cwd, principal, input, () => observations(projectId, cwd)));
          return true;
        }
        throw new Error('METHOD_NOT_ALLOWED');
    }
    if (method !== 'GET') throw new Error('METHOD_NOT_ALLOWED');
    if (route[2] === 'preflight') { json(response, 200, await discoverProject(cwd)); return true; }
    if (route[2] === 'doctor') { credentials.managementOnly(principal); json(response, 200, await diagnose(project.cwd, nativeBinary)); return true; }
    json(response, 200, await invoke(principal, route[2] === 'search' ? 'search_knowledge' : 'lookup_facts', {
      projectId, query: url.searchParams.get('query') ?? '', mode: url.searchParams.get('mode') ?? 'default',
      ...(route[2] === 'search' ? {scope: {
        paths: url.searchParams.getAll('paths'), tools: url.searchParams.getAll('tools'),
        ...(url.searchParams.has('error') ? {error: url.searchParams.get('error')!} : {}),
      }} : {}),
    }));
    return true;
  };
}
