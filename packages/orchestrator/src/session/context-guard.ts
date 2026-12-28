import type { RunnerContextPolicy, SessionRecord } from './types.js';

/** Fractional accumulation keeps ASCII/Chinese estimates independent of delta chunk size. */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const char of text) tokens += char.codePointAt(0)! <= 0x7f ? 0.25 : 1.5;
  return tokens;
}

export function contextLimit(policy: RunnerContextPolicy, reportedWindow?: number): number {
  const window = Math.min(policy.contextWindowTokens, reportedWindow ?? policy.contextWindowTokens);
  return Math.min(Math.floor(window * policy.rotationThresholdRatio), policy.hardTokenBudget ?? Infinity);
}
export function contextExceeded(session: SessionRecord, policy: RunnerContextPolicy): boolean {
  return session.turnCount >= policy.maxSessionTurns
    || (session.reportedTokens !== undefined && session.reportedTokens >= contextLimit(policy, session.reportedWindowTokens));
}
