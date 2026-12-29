import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync,realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TaskService,RunnerRegistry } from '@vane/orchestrator';
import type { Credentials,Principal } from './auth.js';
import type { Projects } from './projects.js';
import { body,json } from './http.js';
import { identitySchema,triggerMetaSchema } from './request-schemas.js';
import { taskKnowledgeSchema } from './context-input.js';

const createTaskSchema = z.object({ projectId: z.string(), runnerId: z.string(), goal: z.string().min(1).max(16000),
  knowledge:taskKnowledgeSchema.optional(),
  acceptance: z.array(z.string().max(4000)).max(32).default([]), kind: z.enum(['general','kb_maintenance']).default('general'),
  frozenPaths:z.array(z.string().min(1).max(512)).max(100).default([]),
  workspaceMode: z.enum(['read_only','external_proposal']).default('read_only'),
  completionPolicy: z.enum(['automatic','human_review']).default('automatic'),
  quotas: z.object({ turns:z.number().int().min(1).max(1000).optional(),wallClockMs:z.number().int().min(1).max(86400000).optional(),
    automaticContinuations:z.number().int().min(0).max(20).optional() }).strict().optional(),
  triggerMeta:triggerMetaSchema.nullable().optional(),dispatch:z.boolean().default(false),
  dispatchMode:z.enum(['single','batch','preempt']).default('single') }).strict();
interface TaskRoutes {readonly request:IncomingMessage;readonly response:ServerResponse;readonly url:URL;readonly method:string;
readonly principal:Principal;readonly credentials:Credentials;readonly dataDir:string;readonly tasks:TaskService;readonly registry:RunnerRegistry;readonly projects:Projects}
export async function taskRoutes(input:TaskRoutes):Promise<boolean> {
const {request,response,url,method,principal,credentials,dataDir,tasks,registry,projects}=input;
        if(url.pathname==='/api/tasks'){
          credentials.managementOnly(principal);
          if(method==='GET'){json(response,200,tasks.list().map(task=>tasks.view(task.id)));return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          const input=createTaskSchema.parse(await body(request)),project=projects.require(input.projectId),sourceCwd=realpathSync(project.cwd);
          const id=randomUUID(),cwd=input.workspaceMode==='read_only'?sourceCwd:join(dataDir,'proposals',id);
          if(input.workspaceMode==='external_proposal')mkdirSync(cwd,{recursive:true});
          const {knowledge,...taskInput}=input;
          const task=tasks.create({...taskInput,...(knowledge?{knowledge}:{}),id,cwd,sourceCwd,triggerMeta:input.triggerMeta??null,
            quotas:{turns:input.quotas?.turns??20,wallClockMs:input.quotas?.wallClockMs??300000,
              automaticContinuations:input.quotas?.automaticContinuations??2}});
          if(input.dispatch)tasks.dispatch(task.id,input.dispatchMode);
          json(response,201,tasks.view(task.id));return true;
        }
        if(url.pathname==='/api/runners'){
          credentials.managementOnly(principal);
          if(method==='GET'){json(response,200,registry.list());return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          const input=z.object({id:z.string().min(1),name:z.string().min(1),driverType:z.enum(['replay','codex_app_server']),
            command:z.array(z.string()).default([]),maxConcurrency:z.number().int().min(1).max(32).default(1),
            contextPolicy:z.object({contextWindowTokens:z.number().int().min(1),maxSessionTurns:z.number().int().min(1).optional()}).strict()}).strict().parse(await body(request));
          json(response,201,registry.create({...input,contextPolicy:{contextWindowTokens:input.contextPolicy.contextWindowTokens,
            maxSessionTurns:input.contextPolicy.maxSessionTurns??20}}));return true;
        }
        const taskRoute=/^\/api\/tasks\/([^/]+)(?:\/(dispatch|stop|answer|continue|review|budget|revise|reconcile))?$/.exec(url.pathname);
        if(taskRoute){
          credentials.managementOnly(principal);const id=decodeURIComponent(taskRoute[1]!);tasks.require(id);
          if(!taskRoute[2]&&method==='GET'){json(response,200,tasks.view(id));return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(taskRoute[2]==='dispatch'){const input=z.object({mode:z.enum(['single','batch','preempt']).default('single')}).strict().parse(await body(request));tasks.dispatch(id,input.mode);}
          if(taskRoute[2]==='stop'){const input=z.object({identity:identitySchema.optional()}).strict().parse(await body(request));
            if(tasks.require(id).dispatch?.phase!=='pending')identitySchema.parse(input.identity);await tasks.stop(id,input.identity);}
          if(taskRoute[2]==='answer'){const input=z.object({identity:identitySchema,requestId:z.string().min(1),decision:z.enum(['allow','deny'])}).strict().parse(await body(request));tasks.answer(id,input.identity,input.requestId,input.decision);}
          if(taskRoute[2]==='continue'){const input=z.object({identity:identitySchema,reason:z.string().min(1).max(4000),automatic:z.boolean().default(false)}).strict().parse(await body(request));tasks.continue(id,input.identity,input.reason,input.automatic);}
          if(taskRoute[2]==='review'){const input=z.object({identity:identitySchema,decision:z.enum(['accept','revise']),note:z.string().min(1).max(4000),recordObservation:z.boolean().default(false)}).strict().parse(await body(request));tasks.review(id,input.identity,input.decision,input.note,input.recordObservation);}
          if(taskRoute[2]==='budget'){const input=z.object({identity:identitySchema,reason:z.string().min(1).max(4000),turns:z.number().int().min(1).max(1000).optional(),
            wallClockMs:z.number().int().min(1).max(86400000).optional(),automaticContinuations:z.number().int().min(0).max(20).optional()}).strict().parse(await body(request));
            tasks.grantBudget(id,input.identity,input.reason,{...(input.turns===undefined?{}:{turns:input.turns}),
              ...(input.wallClockMs===undefined?{}:{wallClockMs:input.wallClockMs}),...(input.automaticContinuations===undefined?{}:{automaticContinuations:input.automaticContinuations})});}
          if(taskRoute[2]==='revise'){const input=z.object({identity:identitySchema,goal:z.string().min(1).max(16000),acceptance:z.array(z.string().max(4000)).max(32),runnerId:z.string().optional()}).strict().parse(await body(request));tasks.revise(id,input.identity,input.goal,input.acceptance,input.runnerId);}
          if(taskRoute[2]==='reconcile'){const input=z.object({identity:identitySchema}).strict().parse(await body(request));await tasks.reconcile(id,input.identity);}
          json(response,200,tasks.view(id));return true;
        }

return false;
}
