import { realpathSync } from 'node:fs';
import { z } from 'zod';
import type { ProposalService, RunbookService } from '@vane/orchestrator';
import type { Credentials } from './auth.js';
import type { Projects } from './projects.js';
import { body, json, type RouteHandler } from './http.js';
const reviewBasis=z.object({revision:z.number().int().min(1),artifactDigest:z.string().regex(/^[a-f0-9]{64}$/)});
export function createRunbookRoutes(runbooks:RunbookService,projects:Projects,proposals:ProposalService,credentials:Credentials):RouteHandler{
  return async({request,response,url,method,principal})=>{
    if(url.pathname==='/api/runbooks'){
      credentials.managementOnly(principal);
      if(method==='GET'){json(response,200,runbooks.list());return true;}
      if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
      const input=z.object({projectId:z.string(),goal:z.string().min(1).max(16000),writerRunnerIds:z.array(z.string()).min(2).max(3),reviewerRunnerIds:z.array(z.string()).min(2).max(3).optional(),dispatch:z.boolean().default(true)}).strict().parse(await body(request));
      const project=projects.require(input.projectId),book=runbooks.create({projectId:input.projectId,goal:input.goal,writerRunnerIds:input.writerRunnerIds,
        ...(input.reviewerRunnerIds?{reviewerRunnerIds:input.reviewerRunnerIds}:{}),sourceCwd:realpathSync(project.cwd)});
      if(input.dispatch)void runbooks.execute(book.id).catch(()=>{});json(response,201,runbooks.require(book.id));return true;
    }
    const route=/^\/api\/runbooks\/([^/]+)(?:\/(dispatch|resume|stop|review|proposals))?$/.exec(url.pathname);if(!route)return false;
    credentials.managementOnly(principal);const id=decodeURIComponent(route[1]!);runbooks.require(id);
    if(!route[2]&&method==='GET'){json(response,200,runbooks.require(id));return true;}if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
    const input=await body(request);
    if(route[2]==='dispatch'){z.object({}).strict().parse(input);void runbooks.execute(id).catch(()=>{});json(response,202,runbooks.require(id));return true;}
    if(route[2]==='resume'){const value=z.object({revision:z.number().int().min(1)}).strict().parse(input);void runbooks.resume(id,value.revision).catch(()=>{});json(response,202,runbooks.require(id));return true;}
    if(route[2]==='stop'){const value=z.object({revision:z.number().int().min(1)}).strict().parse(input);json(response,200,await runbooks.stop(id,value.revision));return true;}
    if(route[2]==='review'){const value=reviewBasis.extend({decision:z.enum(['accept','revise']),note:z.string().min(1).max(4000)}).strict().parse(input);json(response,200,runbooks.review(id,value));return true;}
    if(route[2]==='proposals'){
      const value=reviewBasis.extend({packId:z.string(),path:z.string().min(1),appliesTo:z.array(z.string()).max(100),evidence:z.array(z.string()).max(100)}).strict().parse(input);
      const candidate=runbooks.candidate(id,value),book=runbooks.require(id);
      json(response,201,proposals.propose({projectId:book.projectId,taskId:candidate.taskId,identity:candidate.identity,packId:value.packId,path:value.path,content:candidate.content,appliesTo:value.appliesTo,evidence:value.evidence}));return true;
    }
    throw new Error('METHOD_NOT_ALLOWED');
  };
}
