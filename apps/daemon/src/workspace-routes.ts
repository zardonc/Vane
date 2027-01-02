import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { WorkspaceService, RuntimeStore } from '@vane/orchestrator';
import type { Credentials } from './auth.js';
import { identitySchema } from './request-schemas.js';
import { body, json, type RouteHandler } from './http.js';

const setup=z.object({command:z.string().min(1),args:z.array(z.string()),approvalId:z.string().min(1),evidenceId:z.string().min(1),
  implementationVersion:z.string().min(1),identity:identitySchema,idempotencyKey:z.string().optional()}).strict();
const prepare=z.object({taskId:z.string().min(1),workspaceId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),operationId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  selectedCommit:z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),controlRoot:z.string().optional(),setup:setup.optional(),configuration:z.array(z.string()).optional()}).strict();

export function createWorkspaceRoutes(store:RuntimeStore,workspaces:WorkspaceService,credentials:Credentials,
  notify:()=>void,openIde?:(cwd:string)=>Promise<void>):RouteHandler {
  return async({request,response,url,method,principal})=>{
    if(!url.pathname.startsWith('/api/workspaces'))return false;
    credentials.managementOnly(principal);
    if(url.pathname==='/api/workspaces'&&method==='GET'){json(response,200,workspaces.list(url.searchParams.get('taskId')??undefined));return true;}
    if(url.pathname==='/api/workspaces'&&method==='POST'){
      const input=prepare.parse(await body(request)),task=store.getTask(input.taskId);
      if(!task)throw new Error('NOT_FOUND');
      const controller=new AbortController();request.once('aborted',()=>controller.abort());response.once('close',()=>{if(!response.writableEnded)controller.abort();});
      try{
        const workspace=await workspaces.prepare({...input,sourceCwd:task.workspace?.sourceCwd??task.cwd,
          controlRoot:input.controlRoot??join(dirname(task.workspace?.sourceCwd??task.cwd),'.vane-wt')},controller.signal);
        notify();json(response,201,workspace);
      }catch(error){const message=error instanceof Error?error.message:'';
        if(/^WORKSPACE_[A-Z_]+$/.test(message)){notify();json(response,409,{error:message,alternatives:['read_only','external_proposal']});}
        else throw error;}
      return true;
    }
    const match=/^\/api\/workspaces\/([a-zA-Z0-9_-]+)(?:\/(reconcile|ide))?$/.exec(url.pathname);
    if(!match)throw new Error('NOT_FOUND');
    const record=workspaces.get(match[1]!);if(!record)throw new Error('NOT_FOUND');
    if(!match[2]&&method==='GET'){json(response,200,record);return true;}
    if(match[2]==='reconcile'&&method==='POST'){const current=await workspaces.reconcile(record.id);notify();json(response,200,current);return true;}
    if(match[2]==='ide'&&method==='POST'){
      const current=await workspaces.reconcile(record.id);
      if(current.phase!=='ready')throw new Error('WORKSPACE_NOT_READY');
      if(openIde)await openIde(current.cwd);
      else await new Promise<void>((resolve,reject)=>{const child=spawn('code',['--new-window',current.cwd],{cwd:current.cwd,windowsHide:true,stdio:'ignore'});
        child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('WORKSPACE_IDE_UNAVAILABLE')));});
      json(response,200,{cwd:current.cwd});return true;
    }
    throw new Error('METHOD_NOT_ALLOWED');
  };
}
