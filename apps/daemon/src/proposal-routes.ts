import { z } from 'zod';
import type { ProposalService, RuntimeStore } from '@vane/orchestrator';
import type { ExecutionIdentity } from '@vane/agent-gateway';
import type { Credentials, Principal } from './auth.js';
import type { Projects } from './projects.js';
import { body, json, type RouteHandler } from './http.js';
import { identitySchema, proposalSchema, observationSchema, approvalSchema } from './request-schemas.js';
import { initializationSchema, initializationProposal } from './initialization.js';

interface ProposalServices { readonly ledger: RuntimeStore; readonly projects: Projects; readonly proposals: ProposalService }
interface ProposalAccess {
  readonly credentials: Credentials;
  readonly projectAccess: (principal: Principal, projectId: string, args?: Record<string, unknown>) => void;
  readonly proposalAccess: (principal: Principal, identity: ExecutionIdentity) => void;
}
export function createProposalRoutes({ledger, projects, proposals}: ProposalServices, {credentials, projectAccess, proposalAccess}: ProposalAccess): RouteHandler {
  return async ({request, response, url, method, principal}) => {
    const replacements=/^\/api\/projects\/([^/]+)\/replacements$/.exec(url.pathname);
    if(replacements){const projectId=decodeURIComponent(replacements[1]!);projectAccess(principal,projectId);
      if(method==='GET'){json(response,200,proposals.listReplacements(projectId));return true;}
      if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
      const input=z.object({taskId:z.string(),identity:identitySchema,packId:z.string(),newPath:z.string(),newContent:z.string().max(32000),oldPath:z.string(),oldContent:z.string().max(32000),appliesTo:z.array(z.string()).max(100),evidence:z.array(z.string()).max(100)}).strict().parse(await body(request));
      projectAccess(principal,projectId,{taskId:input.taskId});proposalAccess(principal,input.identity);json(response,201,proposals.proposeReplacement({projectId,...input}));return true;
    }
    const replacement=/^\/api\/replacements\/([^/]+)(?:\/(approve))?$/.exec(url.pathname);
    if(replacement){credentials.managementOnly(principal);const id=decodeURIComponent(replacement[1]!);
      if(method==='GET'&&!replacement[2]){json(response,200,proposals.requireReplacement(id));return true;}
      if(method!=='POST'||replacement[2]!=='approve')throw new Error('METHOD_NOT_ALLOWED');
      const input=z.object({identity:identitySchema,batchDigest:z.string().regex(/^[a-f0-9]{64}$/),approvalRequestId:z.string().min(1).max(128)}).strict().parse(await body(request));
      json(response,200,await proposals.approveReplacement(id,input));return true;
    }
    const initialization = /^\/api\/projects\/([^/]+)\/initialization$/.exec(url.pathname);
    if (initialization) {
      credentials.managementOnly(principal);
      const projectId = decodeURIComponent(initialization[1]!);
      projects.require(projectId);
      if (method === 'GET') { json(response, 200, {knowledgePack: false, fastCard: false, agentInstructions: false}); return true; }
      if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
      json(response, 201, initializationProposal(projectId, initializationSchema.parse(await body(request)), projects, ledger, proposals));
      return true;
    }
    const projectRoute = /^\/api\/projects\/([^/]+)\/(proposals|observations)$/.exec(url.pathname);
    if (projectRoute) {
      const projectId = decodeURIComponent(projectRoute[1]!);
      projectAccess(principal, projectId);
      if (method === 'GET') {
        json(response, 200, projectRoute[2] === 'proposals' ? proposals.list(projectId) : proposals.observations(projectId));
        return true;
      }
      if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
      if (projectRoute[2] === 'proposals') {
        const input = proposalSchema.parse(await body(request));
        projectAccess(principal, projectId, {taskId: input.taskId});
        proposalAccess(principal, input.identity);
        json(response, 201, proposals.propose({projectId, ...input}));
      } else {
        const input = observationSchema.parse(await body(request));
        projectAccess(principal, projectId, {taskId: input.taskId});
        proposalAccess(principal, input.identity);
        json(response, 201, proposals.observe(projectId, input.taskId, input.identity, input.note, input));
      }
      return true;
    }
    const route = /^\/api\/proposals\/([^/]+)\/(approve|reject|conflict|preserve|rebase)$/.exec(url.pathname);
    if (!route) return false;
    credentials.managementOnly(principal);
    const id = decodeURIComponent(route[1]!);
    if (route[2] === 'conflict' && method === 'GET') { json(response, 200, proposals.conflict(id)); return true; }
    if (method !== 'POST') throw new Error('METHOD_NOT_ALLOWED');
    const payload = await body(request);
    switch (route[2]) {
      case 'approve':
        json(response, 200, await proposals.approve(id, approvalSchema.parse(payload)));
        break;
      case 'preserve': {
        const input = z.object({identity: identitySchema, targetDigest: z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(payload);
        json(response, 200, await proposals.preserveExternal(id, input.identity, input.targetDigest));
        break;
      }
      case 'rebase': {
        const input = z.object({identity: identitySchema}).strict().parse(payload);
        json(response, 201, proposals.rebase(id, input.identity));
        break;
      }
      case 'reject': {
        const input = z.object({identity: identitySchema, note: z.string().min(1).max(8000)}).strict().parse(payload);
        json(response, 200, proposals.reject(id, input.identity, input.note));
        break;
      }
      default:
        return false;
    }
    return true;
  };
}
