import type Database from 'better-sqlite3';
import type { OkfDocumentInput } from '../okf/index.js';
import { parseOkfDocument } from '../okf/index.js';
import { freezeValue } from '../okf/values.js';
import type { AnchorSourcePort } from './anchors.js';
import type { KnowledgeDependency, KnowledgeEvidencePort } from './evidence.js';
import { sameContext } from './evidence.js';
import type { FreshnessConfig } from './index.js';
import type { ProjectFactsPort } from '../store/facts.js';

export interface RecheckSnapshot { readonly sources?: AnchorSourcePort; readonly evidence?: KnowledgeEvidencePort; readonly facts?: ProjectFactsPort;
  readonly configurations: ReadonlyMap<string, FreshnessConfig> }
/** Capture external evidence before acquiring a SQLite writer transaction. */
export function captureRecheck(db: Database.Database, inputs: readonly (OkfDocumentInput & { sha256: string })[],
  sources?: AnchorSourcePort, evidence?: KnowledgeEvidencePort, facts?: ProjectFactsPort): RecheckSnapshot {
  const approved = evidence ? freezeValue(structuredClone(evidence.read())) : undefined;
  const context = evidence ? freezeValue({ ...evidence.context }) : undefined;
  const sourceValues = new Map<string, string | null>(), environmentValues = new Map<string, string | null>();
  let capturedSourceSnapshot:string|null|undefined;
  const key = (packId: string, path: string) => JSON.stringify([packId, path]);
  const readSource = (packId: string, path: string) => {
    const identity = key(packId, path);
    if (!sourceValues.has(identity)) sourceValues.set(identity, sources?.read(packId, path) ?? null);
  };
  const dependencies = (values: readonly KnowledgeDependency[] | undefined) => {
    if (!Array.isArray(values)) return;
    for (const value of values) {
      if(value?.kind==='source_snapshot'&&capturedSourceSnapshot===undefined)capturedSourceSnapshot=evidence?.sourceSnapshot?.()??null;
      if (value?.kind === 'source' && typeof value.packId === 'string' && typeof value.path === 'string') readSource(value.packId, value.path);
      if (value?.kind === 'environment' && typeof value.name === 'string' && !environmentValues.has(value.name)) {
        environmentValues.set(value.name, evidence?.environment?.(value.name) ?? null);
      }
    }
  };
  for (const record of approved?.contents ?? []) if (context && sameContext(record?.context, context)) dependencies(record?.dependencies);
  for (const record of approved?.mounts ?? []) if (context && sameContext(record?.context, context)) dependencies(record?.dependencies);
  const rows = db.prepare('SELECT n.pack_id, n.rel_path, n.sha256, f.config_json FROM nodes n JOIN node_freshness f ON f.node_id=n.id')
    .all() as { pack_id: string; rel_path: string; sha256: string; config_json: string }[];
  const cached = new Map(rows.map(row => [key(row.pack_id, row.rel_path), row]));
  const configurations = new Map<string, FreshnessConfig>();
  for (const input of inputs) {
    const previous = cached.get(key(input.packId, input.relPath));
    const config = previous?.sha256 === input.sha256 ? JSON.parse(previous.config_json) as FreshnessConfig : undefined;
    if (config) configurations.set(key(input.packId, input.relPath), config);
    const anchors = config?.anchors ?? parseOkfDocument(input).console.anchors;
    for (const anchor of anchors) readSource(input.packId, anchor.path);
  }
  const declarationFiles = facts?.read();
  return {
    configurations,
    ...(sources ? { sources: { roots: sources.roots, read: (packId: string, path: string) => {
      const identity = key(packId, path);
      if (!sourceValues.has(identity)) throw new Error('Uncaptured source evidence');
      return sourceValues.get(identity)!;
    } } } : {}),
    ...(evidence ? { evidence: { context: context!, read: () => approved!, environment: (name: string) => environmentValues.get(name) ?? null,sourceSnapshot:()=>capturedSourceSnapshot??null } } : {}),
    ...(facts ? { facts: { ...facts, read: () => declarationFiles! } } : {}),
  };
}
