import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TaskService,WorkspaceService } from '@vane/orchestrator';
import type { Credentials } from './auth.js';
import type { Projects } from './projects.js';
import { body, json, type RouteHandler } from './http.js';
import { identitySchema, triggerMetaSchema } from './request-schemas.js';
import { taskKnowledgeSchema } from './context-input.js';

const createTaskSchema = z.object({
  deliveryContract:z.enum(['branch','baseline_patch']).default('branch'),
  projectId: z.string(), runnerId: z.string(), goal: z.string().min(1).max(16000),
  knowledge: taskKnowledgeSchema.optional(),
  acceptance: z.array(z.string().max(4000)).max(32).default([]),
  kind: z.enum(['general', 'kb_maintenance']).default('general'),
  frozenPaths: z.array(z.string().min(1).max(512)).max(100).default([]),
  workspaceMode: z.enum(['read_only', 'external_proposal','worktree']).default('read_only'),
  completionPolicy: z.enum(['automatic', 'human_review']).default('automatic'),
  quotas: z.object({
    turns: z.number().int().min(1).max(1000).optional(),
    wallClockMs: z.number().int().min(1).max(86400000).optional(),
    automaticContinuations: z.number().int().min(0).max(20).optional(),
  }).strict().optional(),
  triggerMeta: triggerMetaSchema.nullable().optional(), dispatch: z.boolean().default(false),
  dispatchMode: z.enum(['single', 'batch', 'preempt']).default('single'),
}).strict();

interface TaskServices { readonly dataDir: string; readonly tasks: TaskService; readonly projects: Projects;readonly workspaces:WorkspaceService }
export function createTaskRoutes({dataDir, tasks, projects,workspaces}: TaskServices, credentials: Credentials): RouteHandler {
  return async ({request, response, url, method, principal}) => {
    if (url.pathname === '/api/tasks') {
      credentials.managementOnly(principal);
      if (method === 'GET') { json(response, 200, tasks.list().map(task => tasks.view(task.id))); return true; }
      if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
      const input = createTaskSchema.parse(await body(request)), project = projects.require(input.projectId);
      const sourceCwd = realpathSync(project.cwd), id = randomUUID();
      const cwd = input.workspaceMode === 'external_proposal' ? join(dataDir, 'proposals', id):sourceCwd;
      if (input.workspaceMode === 'external_proposal') mkdirSync(cwd, {recursive: true});
      const {knowledge, ...taskInput} = input;
      const task = tasks.create({
        ...taskInput, ...(knowledge ? {knowledge} : {}), id, cwd, sourceCwd, triggerMeta: input.triggerMeta ?? null,
        quotas: {
          turns: input.quotas?.turns ?? 20, wallClockMs: input.quotas?.wallClockMs ?? 300000,
          automaticContinuations: input.quotas?.automaticContinuations ?? 2,
        },
      });
      if (input.dispatch) tasks.dispatch(task.id, input.dispatchMode);
      json(response, 201, tasks.view(task.id));
      return true;
    }
    const route = /^\/api\/tasks\/([^/]+)(?:\/(dispatch|stop|answer|continue|review|budget|revise|reconcile|workspace))?$/.exec(url.pathname);
    if (!route) return false;
    credentials.managementOnly(principal);
    const id = decodeURIComponent(route[1]!);
    tasks.require(id);
    if (!route[2] && method === 'GET') { json(response, 200, tasks.view(id)); return true; }
    if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
    const payload = route[2] ? await body(request) : undefined;
    switch (route[2]) {
      case 'workspace':{
        const input=z.object({workspaceId:z.string(),cwd:z.string(),baselineSha:z.string(),writeBoundary:z.string()}).strict().parse(payload);
        const record=await workspaces.validateExecution(input);tasks.bindWorkspace(id,record,input);break;
      }
      case 'dispatch': {
        const input = z.object({mode: z.enum(['single', 'batch', 'preempt']).default('single')}).strict().parse(payload);
        tasks.dispatch(id, input.mode); break;
      }
      case 'stop': {
        const input = z.object({identity: identitySchema.optional()}).strict().parse(payload);
        if (tasks.require(id).dispatch?.phase !== 'pending') identitySchema.parse(input.identity);
        await tasks.stop(id, input.identity); break;
      }
      case 'answer': {
        const input = z.object({identity: identitySchema, requestId: z.string().min(1), decision: z.enum(['allow', 'deny'])}).strict().parse(payload);
        tasks.answer(id, input.identity, input.requestId, input.decision); break;
      }
      case 'continue': {
        const input = z.object({identity: identitySchema, reason: z.string().min(1).max(4000), automatic: z.boolean().default(false)}).strict().parse(payload);
        tasks.continue(id, input.identity, input.reason, input.automatic); break;
      }
      case 'review': {
        const input = z.object({identity: identitySchema, decision: z.enum(['accept', 'revise']), note: z.string().min(1).max(4000), recordObservation: z.boolean().default(false)}).strict().parse(payload);
        tasks.review(id, input.identity, input.decision, input.note, input.recordObservation); break;
      }
      case 'budget': {
        const input = z.object({
          identity: identitySchema, reason: z.string().min(1).max(4000),
          turns: z.number().int().min(1).max(1000).optional(),
          wallClockMs: z.number().int().min(1).max(86400000).optional(),
          automaticContinuations: z.number().int().min(0).max(20).optional(),
        }).strict().parse(payload);
        tasks.grantBudget(id, input.identity, input.reason, {
          ...(input.turns === undefined ? {} : {turns: input.turns}),
          ...(input.wallClockMs === undefined ? {} : {wallClockMs: input.wallClockMs}),
          ...(input.automaticContinuations === undefined ? {} : {automaticContinuations: input.automaticContinuations}),
        }); break;
      }
      case 'revise': {
        const input = z.object({identity: identitySchema, goal: z.string().min(1).max(16000), acceptance: z.array(z.string().max(4000)).max(32), runnerId: z.string().optional()}).strict().parse(payload);
        tasks.revise(id, input.identity, input.goal, input.acceptance, input.runnerId); break;
      }
      case 'reconcile': {
        const input = z.object({identity: identitySchema}).strict().parse(payload);
        await tasks.reconcile(id, input.identity); break;
      }
    }
    json(response, 200, tasks.view(id));
    return true;
  };
}
