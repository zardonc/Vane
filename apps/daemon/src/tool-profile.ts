import { z } from 'zod';
import { previewSchema } from './context-input.js';
import type { Principal } from './auth.js';
import {proposalSchema,observationSchema,knowledgeScopeSchema} from './request-schemas.js';

const searchSchema = z.object({ projectId: z.string().min(1), query: z.string().max(512).default(''),
  mode: z.enum(['default', 'inspect']).optional(),scope:knowledgeScopeSchema.optional() }).strict();
export const readTools = [
  { name: 'lookup_facts', description: 'Inspect declared and Run-bound execution facts', inputSchema: searchSchema },
  { name: 'preview_context', description: 'Preview rechecked Tier 0–3 context',
    inputSchema: previewSchema.extend({ projectId: z.string().min(1) }) },
  { name: 'search_knowledge', description: 'Search current project knowledge with exclusion reasons', inputSchema: searchSchema },
] as const;
export const proposalTools=[
  {name:'flag_observation',description:'Record a scoped L1 observation without changing knowledge',inputSchema:observationSchema.extend({projectId:z.string()})},
  {name:'propose_knowledge_patch',description:'Submit a shadow proposal for human review; cannot approve or write a knowledge pack',inputSchema:proposalSchema.extend({projectId:z.string()})},
] as const;
export const agentTools=[...readTools,...proposalTools] as const;

/** Tier 0 and MCP advertise the same current, server-owned definitions. */
export function toolProfile(principal: Principal) {
  return { role: principal.kind === 'management' ? 'management' : principal.scope.role,
    accessMode: principal.kind === 'management' ? 'management' : principal.scope.accessMode,
    tools: agentTools.map(tool => ({ name: tool.name, description: tool.description, access: proposalTools.some(value=>value.name===tool.name)?'proposal':'read',
      inputSchema: z.toJSONSchema(tool.inputSchema, { io: 'input', target: 'draft-7' }) })) };
}
