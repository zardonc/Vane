import { parseOkfDocument, type OkfDocument, type OkfDocumentInput, type OkfWarning } from './index.js';
import { normalizeConceptId } from './paths.js';
import { freezeValue } from './values.js';

export interface OkfBundleInput {
  readonly packId: string;
  readonly documents: readonly Omit<OkfDocumentInput, 'packId'>[];
}
export interface OkfReplacement {
  readonly state: 'resolved' | 'missing' | 'cycle' | 'external' | 'invalid' | 'asset' | 'unknown';
  readonly chain: readonly string[];
  readonly target: readonly [string, string] | null;
}
export interface OkfBundle {
  readonly packId: string;
  readonly documents: readonly OkfDocument[];
  readonly replacements: Readonly<Record<string, OkfReplacement>>;
  readonly warnings: readonly OkfWarning[];
}
function replacement(start: OkfDocument, byId: ReadonlyMap<string, OkfDocument>): OkfReplacement {
  const chain: string[] = [];
  const visited = new Set<string>();
  let current = start;
  while (current.conceptId !== null) {
    const id = current.conceptId;
    chain.push(id);
    if (visited.has(id)) return { state: 'cycle', chain, target: null };
    visited.add(id);
    const next = current.supersededBy;
    if (!next) return { state: 'resolved', chain, target: current.key };
    if (chain.length >= 6) return { state: 'unknown', chain, target: null };
    if (next.kind !== 'concept') return { state: next.kind, chain, target: null };
    const found = byId.get(normalizeConceptId(next.conceptId));
    if (!found) return { state: 'missing', chain: [...chain, next.conceptId], target: null };
    current = found;
  }
  return { state: 'invalid', chain, target: null };
}
/** Parsing and replacement traversal only; no disk reads, indexing, or write-back. */
export function parseOkfBundle(input: OkfBundleInput): OkfBundle {
  const documents = input.documents.map(document => parseOkfDocument({ ...document, packId: input.packId }));
  const byId = new Map<string, OkfDocument>();
  const logicalIds = new Set<string>();
  for (const document of documents) {
    if (document.conceptId === null) continue;
    const logicalId = document.key![1];
    if (logicalIds.has(logicalId)) throw new Error(`Duplicate concept identity: ${logicalId}`);
    logicalIds.add(logicalId);
    byId.set(logicalId, document);
  }
  const replacements: Record<string, OkfReplacement> = Object.create(null);
  const warnings = documents.flatMap(document => document.warnings);
  for (const document of byId.values()) {
    const id = document.conceptId!;
    replacements[id] = replacement(document, byId);
    if (replacements[id].state !== 'resolved') warnings.push({ code: `replacement-${replacements[id].state}`, message: `Replacement for ${id} is ${replacements[id].state}` });
  }
  return freezeValue({ packId: input.packId, documents, replacements, warnings });
}
