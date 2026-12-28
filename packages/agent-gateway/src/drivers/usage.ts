import type { TokenUsage } from '../driver/contracts.js';
import { object } from './shared.js';
export function count(value: unknown): number | undefined {
  if (value === undefined || value === null) return;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid_usage');
  return value;
}
export function tokenUsage(value: unknown, acp = false): TokenUsage | undefined {
  if (value === undefined || value === null) return;
  const raw = object(value);
  const totalTokens = count(raw.totalTokens), inputTokens = count(raw.inputTokens), outputTokens = count(raw.outputTokens);
  if (totalTokens === undefined || inputTokens === undefined || outputTokens === undefined) return;
  const cachedInputTokens = count(acp ? raw.cachedReadTokens : raw.cachedInputTokens);
  const reasoningOutputTokens = count(acp ? raw.thoughtTokens : raw.reasoningOutputTokens);
  const cacheWriteTokens = count(acp ? raw.cachedWriteTokens : raw.cacheWriteTokens);
  return { totalTokens, inputTokens, outputTokens, ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}), ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}), ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}) };
}
export function addUsage(base: TokenUsage | undefined, last: TokenUsage): TokenUsage {
  return Object.fromEntries(Object.entries(last).map(([key, value]) => [key, value + (base?.[key as keyof TokenUsage] ?? 0)])) as unknown as TokenUsage;
}
export class UsageLedger {
  lifetime?: TokenUsage;
  record(value: TokenUsage): void {
    for (const key of Object.keys(value) as (keyof TokenUsage)[]) {
      if (value[key]! < (this.lifetime?.[key] ?? 0)) throw new Error('non_monotonic_usage');
      count(value[key]);
    }
    this.lifetime = Object.freeze({ ...this.lifetime, ...value });
  }
}
