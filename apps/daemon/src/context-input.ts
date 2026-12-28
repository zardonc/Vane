import { z } from 'zod';

const key = z.tuple([z.string().min(1), z.string().min(1)]);
export const previewSchema = z.object({
  query: z.string().max(512).default(''), goal: z.string().max(8192).default(''),
  pin: z.array(key).max(100).default([]), mute: z.array(key).max(100).default([]),
  tier1Bytes: z.number().int().min(256).max(131072).default(32768),
  tier2Bytes: z.number().int().min(128).max(32768).default(1536),
  scope: z.object({ paths: z.array(z.string().max(512)).max(50).optional(),
    tools: z.array(z.string().max(512)).max(50).optional(), error: z.string().max(512).optional() }).strict().optional(),
  constraints: z.array(z.string().max(1024)).max(32).default([]),
  handoff: z.object({ verified: z.string().max(4096).describe('Caller-reported text; the daemon has not verified this evidence'), unresolved: z.string().max(4096),
    next: z.string().max(4096) }).strict().optional(),
}).strict();
