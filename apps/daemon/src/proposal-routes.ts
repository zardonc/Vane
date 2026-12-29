import type { IncomingMessage,ServerResponse } from 'node:http';
import { z } from 'zod';
import type { ExecutionIdentity } from '@vane/agent-gateway';
import type { RuntimeStore,ProposalService } from '@vane/orchestrator';
import type { Credentials,Principal } from './auth.js';
import type { Projects } from './projects.js';
import { body,json } from './http.js';
import { identitySchema,proposalSchema,observationSchema,approvalSchema } from './request-schemas.js';
import { initializationSchema,initializationProposal } from './initialization.js';

interface ProposalRoutes {readonly request:IncomingMessage;readonly response:ServerResponse;readonly url:URL;readonly method:string;
readonly principal:Principal;readonly credentials:Credentials;readonly ledger:RuntimeStore;readonly projects:Projects;readonly proposals:ProposalService;
readonly projectAccess:(principal:Principal,projectId:string,args?:Record<string,unknown>)=>void;readonly proposalAccess:(principal:Principal,identity:ExecutionIdentity)=>void}
export async function proposalRoutes(input:ProposalRoutes):Promise<boolean> {
const {request,response,url,method,principal,credentials,ledger,projects,proposals,projectAccess,proposalAccess}=input;
        const initialization=/^\/api\/projects\/([^/]+)\/initialization$/.exec(url.pathname);
        if(initialization){credentials.managementOnly(principal);const projectId=decodeURIComponent(initialization[1]!);projects.require(projectId);
          if(method==='GET'){json(response,200,{knowledgePack:false,fastCard:false,agentInstructions:false});return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          json(response,201,initializationProposal(projectId,initializationSchema.parse(await body(request)),projects,ledger,proposals));return true;}
        const proposalProject=/^\/api\/projects\/([^/]+)\/(proposals|observations)$/.exec(url.pathname);
        if(proposalProject){
          const projectId=decodeURIComponent(proposalProject[1]!);projectAccess(principal,projectId);
          if(method==='GET'){json(response,200,proposalProject[2]==='proposals'?proposals.list(projectId):proposals.observations(projectId));return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(proposalProject[2]==='proposals'){const input=proposalSchema.parse(await body(request));projectAccess(principal,projectId,{taskId:input.taskId});proposalAccess(principal,input.identity);json(response,201,proposals.propose({projectId,...input}));}
          else {const input=observationSchema.parse(await body(request));projectAccess(principal,projectId,{taskId:input.taskId});proposalAccess(principal,input.identity);json(response,201,proposals.observe(projectId,input.taskId,input.identity,input.note,input));}
          return true;
        }
        const proposalRoute=/^\/api\/proposals\/([^/]+)\/(approve|reject|conflict|preserve|rebase)$/.exec(url.pathname);
        if(proposalRoute){
          credentials.managementOnly(principal);const id=decodeURIComponent(proposalRoute[1]!);
          if(proposalRoute[2]==='conflict'&&method==='GET'){json(response,200,proposals.conflict(id));return true;}
          if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
          if(proposalRoute[2]==='approve'){json(response,200,await proposals.approve(id,approvalSchema.parse(await body(request))));}
          else if(proposalRoute[2]==='preserve'){const input=z.object({identity:identitySchema,targetDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await body(request));json(response,200,await proposals.preserveExternal(id,input.identity,input.targetDigest));}
          else if(proposalRoute[2]==='rebase'){const input=z.object({identity:identitySchema}).strict().parse(await body(request));json(response,201,proposals.rebase(id,input.identity));}
          else {const input=z.object({identity:identitySchema,note:z.string().min(1).max(8000)}).strict().parse(await body(request));json(response,200,proposals.reject(id,input.identity,input.note));}return true;
        }

return false;
}
