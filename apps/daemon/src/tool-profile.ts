import { z } from 'zod';
import { previewSchema } from './context-input.js';
import type { Principal } from './auth.js';

const searchSchema = z.object({ projectId: z.string().min(1), query: z.string().max(512).default(''),
  mode: z.enum(['default', 'inspect']).optional() }).strict();
export const readTools = [
  { name: 'lookup_facts', description: 'Inspect declared project facts', inputSchema: searchSchema },
  { name: 'preview_context', description: 'Preview rechecked Tier 0–3 context',
    inputSchema: previewSchema.extend({ projectId: z.string().min(1) }) },
  { name: 'search_knowledge', description: 'Search current project knowledge with exclusion reasons', inputSchema: searchSchema },
] as const;

/** Tier 0 and MCP advertise the same current, server-owned definitions. */
export function toolProfile(principal: Principal) {
  return { role: principal.kind === 'management' ? 'management' : principal.scope.role,
    accessMode: principal.kind === 'management' ? 'management' : principal.scope.accessMode,
    tools: readTools.map(tool => ({ name: tool.name, description: tool.description, access: 'read',
      inputSchema: z.toJSONSchema(tool.inputSchema, { io: 'input', target: 'draft-7' }) })) };
}
