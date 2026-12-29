import { createHash } from 'node:crypto';
import { normalizeConceptId } from '../okf/paths.js';
import type { AnchorSourcePort, FreshnessState } from './anchors.js';
import type { DeclaredProvenance } from './provenance.js';

export interface KnowledgeContext {
  readonly workspaceId: string;
  readonly sourceVersion: string;
  readonly environmentDigest: string;
}
export type KnowledgeDependency =
  | { readonly kind: 'source'; readonly packId: string; readonly path: string; readonly sha256: string }
  | { readonly kind: 'source_snapshot'; readonly sha256:string }
  | { readonly kind: 'environment'; readonly name: string; readonly sha256: string };
export interface KnowledgeContentConfirmation {
  readonly approvalRef: string;
  readonly key: readonly [string, string];
  readonly context: KnowledgeContext;
  readonly sha256: string;
  readonly dependencies: readonly KnowledgeDependency[];
}
export interface KnowledgeMountFile { readonly relPath: string; readonly sha256: string }
export interface KnowledgeMountSnapshot {
  readonly packId: string;
  readonly sha256: string;
  readonly files: readonly KnowledgeMountFile[];
}
export interface KnowledgeMountConfirmation {
  readonly approvalRef: string;
  readonly snapshot: KnowledgeMountSnapshot;
  readonly context: KnowledgeContext;
  readonly dependencies: readonly KnowledgeDependency[];
}
/** Caller-owned approved evidence, outside the disposable index. No approval writes are exposed. */
export interface KnowledgeEvidencePort {
  readonly context: KnowledgeContext;
  readonly read: () => { readonly contents: readonly KnowledgeContentConfirmation[]; readonly mounts?: readonly KnowledgeMountConfirmation[];
    readonly updating?: readonly (readonly [string,string])[] };
  /** Current safe SHA-256 digest, never an environment value or secret. */
  readonly environment?: (name: string) => string | null;
  readonly sourceSnapshot?: () => string | null;
}
export interface ContentEvidence {
  readonly state: Exclude<FreshnessState, 'updating'>;
  readonly notices: readonly string[];
}
export const isEvidenceHash = (value: string): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export function sameContext(a: KnowledgeContext, b: KnowledgeContext): boolean {
  return !!a && !!b && ['workspaceId', 'sourceVersion', 'environmentDigest'].every(field => {
    const key = field as keyof KnowledgeContext;
    return typeof a[key] === 'string' && !!a[key] && a[key] === b[key];
  });
}
export function contentEvidence(options: {
  key: readonly [string, string]; sha256: string; pitfall: boolean;
  port: KnowledgeEvidencePort | undefined; confirmations: readonly KnowledgeContentConfirmation[];
  sources: AnchorSourcePort | undefined; sourceHashes: Map<string, string | null>;
  fallback: KnowledgeContentConfirmation | undefined;
  declared?: DeclaredProvenance;
}): ContentEvidence | null {
  const { port } = options;
  if (!port) return null;
  const matches = options.confirmations.filter(value => Array.isArray(value.key) && value.key[0] === options.key[0]
    && typeof value.key[1] === 'string' && normalizeConceptId(value.key[1]) === options.key[1]);
  let applicable = matches.filter(value => sameContext(value.context, port.context));
  if (!applicable.length && options.fallback && sameContext(options.fallback.context, port.context)) applicable = [options.fallback];
  if (!matches.length && !applicable.length) return null;
  if (applicable.length !== 1) return { state: 'unknown', notices: ['Content confirmation is missing or ambiguous for the current workspace/source/environment'] };
  const baseline = applicable[0]!;
  if (typeof baseline.approvalRef !== 'string' || !baseline.approvalRef.trim() || !isEvidenceHash(baseline.sha256)
    || !Array.isArray(baseline.dependencies)) return { state: 'unknown', notices: ['Invalid approved content baseline'] };
  const notices: string[] = [];
  let changed = baseline.sha256.toLowerCase() !== options.sha256;
  if (changed) notices.push('Confirmed knowledge content changed');
  let unknown = false;
  if (options.declared?.invalid) { unknown = true; notices.push('Unsupported or invalid declared provenance'); }
  for (const required of options.declared?.dependencies ?? []) {
    if (!baseline.dependencies.some(value => value?.kind === required.kind && (required.kind === 'source'
      ? value.kind === 'source' && value.packId === required.packId && value.path === required.path
      : value.kind === 'environment' && value.name === required.name))) {
      unknown = true; notices.push('Declared provenance lacks a confirmed dependency baseline');
    }
  }
  for (const dependency of baseline.dependencies) {
    if (!dependency || typeof dependency !== 'object' || !isEvidenceHash(dependency.sha256)) { unknown = true; notices.push('Invalid declared dependency baseline'); continue; }
    let actual: string | null;
    if (dependency.kind === 'source' && typeof dependency.packId === 'string' && dependency.packId
      && typeof dependency.path === 'string' && dependency.path) {
      const key = JSON.stringify([dependency.packId, dependency.path]);
      if (!options.sourceHashes.has(key)) {
        const source = options.sources?.read(dependency.packId, dependency.path) ?? null;
        options.sourceHashes.set(key, source === null ? null : createHash('sha256').update(source, 'utf8').digest('hex'));
      }
      actual = options.sourceHashes.get(key)!;
    } else if(dependency.kind==='source_snapshot')actual=port.sourceSnapshot?.()??null;
    else if (dependency.kind === 'environment' && typeof dependency.name === 'string' && dependency.name) actual = port.environment?.(dependency.name) ?? null;
    else { unknown = true; notices.push('Unknown declared dependency'); continue; }
    if (actual === null || !isEvidenceHash(actual)) { unknown = true; notices.push('Declared dependency is missing or unknown'); }
    else if (actual.toLowerCase() !== dependency.sha256.toLowerCase()) { changed = true; notices.push('Declared dependency changed'); }
  }
  if (options.pitfall && (!baseline.dependencies.some(value => value?.kind === 'source'||value?.kind==='source_snapshot')
    || !baseline.dependencies.some(value => value?.kind === 'environment'))) {
    unknown = true; notices.push('Pitfall requires applicable source and environment evidence');
  }
  return { state: unknown ? 'unknown' : changed ? 'stale' : 'fresh', notices };
}
