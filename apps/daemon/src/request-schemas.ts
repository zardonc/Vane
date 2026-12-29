import { z } from 'zod';
export const knowledgeScopeSchema=z.object({paths:z.array(z.string().max(512)).max(100).optional(),tools:z.array(z.string().max(512)).max(32).optional(),error:z.string().max(4000).optional()}).strict().transform(input=>({
  ...(input.paths?{paths:input.paths}:{}),...(input.tools?{tools:input.tools}:{}),...(input.error!==undefined?{error:input.error}:{}),
}));

export const identitySchema=z.object({workspaceId:z.string(),ownerIncarnation:z.string(),runId:z.string(),runEpoch:z.number().int().min(1),
  expectedTurnId:z.string().optional(),requirementRevision:z.number().int().min(1)}).strict().transform(input=>{
    const {expectedTurnId,...rest}=input;return expectedTurnId===undefined?rest:{...rest,expectedTurnId};
  });
export const proposalSchema=z.object({taskId:z.string(),identity:identitySchema,packId:z.string().min(1),path:z.string().min(1),
  content:z.string().min(1).max(48000),appliesTo:z.array(z.string().min(1)).max(32).default([]),
  evidence:z.array(z.string().min(1)).min(1).max(32)}).strict();
export const observationSchema=z.object({taskId:z.string(),identity:identitySchema,note:z.string().max(8000).default(''),
  kind:z.enum(['note','pitfall']).default('note'),appliesTo:z.array(z.string().min(1).max(512)).max(32).default([]),
  trap:z.string().min(1).max(4000).optional(),fix:z.string().min(1).max(4000).optional(),
  evidence:z.array(z.string().min(1).max(4000)).max(32).default([]),invalidatedBy:z.string().min(1).max(4000).optional()}).strict();
export const approvalSchema=z.object({identity:identitySchema,artifactDigest:z.string().regex(/^[a-f0-9]{64}$/),
  targetDigest:z.string().regex(/^[a-f0-9]{64}$/),approvalRequestId:z.string().min(1).max(128)}).strict();
