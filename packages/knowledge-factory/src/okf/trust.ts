import { deadline } from '../freshness/deadline.js';
import type { OkfWarning } from './index.js';

export interface OkfVerification {
  readonly by: string;
  readonly at: string;
}
export interface OkfTrust {
  /** Producer-declared advisory trust, never evidence of a Vane command executing. */
  readonly tier: 'unverified' | 'machine-confirmed' | 'human-reviewed';
  readonly currentVerifications: readonly OkfVerification[];
}
export function parseTrust(frontmatter: Readonly<Record<string, unknown>>, warnings: OkfWarning[]): OkfTrust {
  const generated = frontmatter.generated;
  let changedAt: number | null = null;
  let validGeneration = true;
  if (generated != null) {
    const fields = typeof generated === 'object' && !Array.isArray(generated) ? generated as Record<string, unknown> : {};
    const time = deadline(fields.at);
    validGeneration = typeof fields.by === 'string' && !!fields.by.trim() && time.expires !== null && !time.invalid;
    changedAt = time.expires;
    if (!validGeneration) warnings.push({ code: 'invalid-generated', message: 'Current generation has no valid actor and content-change timestamp' });
  }
  const declared = frontmatter.verified == null ? [] : Array.isArray(frontmatter.verified) ? frontmatter.verified : [frontmatter.verified];
  const currentVerifications: OkfVerification[] = [];
  for (const value of declared) {
    const fields = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const time = deadline(fields.at);
    if (typeof fields.by !== 'string' || !fields.by.trim() || typeof fields.at !== 'string' || time.expires === null || time.invalid) {
      warnings.push({ code: 'invalid-verification', message: 'Verification events require an actor and valid timestamp' });
      continue;
    }
    if (validGeneration && (changedAt === null || time.expires >= changedAt)) currentVerifications.push({ by: fields.by, at: fields.at });
  }
  return trustFromVerifications(currentVerifications);
}
export function trustFromVerifications(currentVerifications: readonly OkfVerification[]): OkfTrust {
  const tier = currentVerifications.some(event => event.by.startsWith('human:') && event.by.length > 6)
    ? 'human-reviewed' : currentVerifications.length ? 'machine-confirmed' : 'unverified';
  return { tier, currentVerifications };
}
