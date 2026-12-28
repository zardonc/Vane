import { resolveOkfReference } from '../okf/paths.js';
import type { KnowledgeDependency } from './evidence.js';

export type DeclaredDependency = Omit<Extract<KnowledgeDependency, { kind: 'source' }>, 'sha256'>
  | Omit<Extract<KnowledgeDependency, { kind: 'environment' }>, 'sha256'>;
export interface DeclaredProvenance { readonly dependencies: readonly DeclaredDependency[]; readonly invalid: boolean }

/** Unsupported provenance is retained by the parser, but cannot prove freshness. */
export function declaredProvenance(packId: string, relPath: string, value: unknown): DeclaredProvenance {
  if (value === undefined || value === null) return { dependencies: [], invalid: false };
  if (!Array.isArray(value)) return { dependencies: [], invalid: true };
  const dependencies: DeclaredDependency[] = []; let invalid = false;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') { invalid = true; continue; }
    if (typeof entry.environment === 'string' && entry.environment) {
      dependencies.push({ kind: 'environment', name: entry.environment }); continue;
    }
    if (typeof entry.resource !== 'string' || !entry.resource) { invalid = true; continue; }
    const reference = resolveOkfReference(relPath, entry.resource);
    if (reference.kind === 'asset') dependencies.push({ kind: 'source', packId, path: reference.path });
    else if (reference.kind === 'concept') dependencies.push({ kind: 'source', packId, path: `${reference.conceptId}.md` });
    else invalid = true;
  }
  return { dependencies, invalid };
}
