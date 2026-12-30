import { z } from 'zod';
import { knowledgeScopeSchema } from './request-schemas.js';

const key = z.tuple([z.string().min(1), z.string().min(1)]);
const knowledgeSelectionFields={
  query:z.string().max(512).default(''),pin:z.array(key).max(100).default([]),mute:z.array(key).max(100).default([]),
  scope:knowledgeScopeSchema.optional(),
};
export const taskKnowledgeSchema=z.object(knowledgeSelectionFields).strict().transform(({scope,...input})=>scope?{...input,scope}:input);
export const previewSchema = z.object({
  ...knowledgeSelectionFields,goal:z.string().max(16000).default(''),
  tier1Bytes: z.number().int().min(256).max(131072).default(32768),
  tier2Bytes: z.number().int().min(128).max(32768).default(1536),
  constraints: z.array(z.string().max(1024)).max(32).default([]),
  handoff: z.object({ verified: z.string().max(4096).describe('Caller-reported text; the daemon has not verified this evidence'), unresolved: z.string().max(4096),
    next: z.string().max(4096) }).strict().optional(),
}).strict();
