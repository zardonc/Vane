import type Database from 'better-sqlite3';
import type { OkfDocument } from '../okf/index.js';
import type { OkfAnchor } from '../okf/console.js';
import { validateAnchor, type AnchorSourcePort, type AnchorValidation, type FreshnessState } from './anchors.js';
import { graphEdges, walkGraph } from '../graph/index.js';
import { freezeValue } from '../okf/values.js';
import { applyUpdating } from './batches.js';
import { deadline } from './deadline.js';
import { contentEvidence, type KnowledgeEvidencePort } from './evidence.js';
import { readMountEvidence } from '../store/mounts.js';
import { normalizeConceptId } from '../okf/paths.js';
import type { KnowledgeContentConfirmation } from './evidence.js';
import { declaredProvenance, type DeclaredProvenance } from './provenance.js';
export type { KnowledgeContext, KnowledgeDependency, KnowledgeContentConfirmation, KnowledgeEvidencePort,
  KnowledgeMountFile, KnowledgeMountSnapshot, KnowledgeMountConfirmation } from './evidence.js';
export * from './anchors.js';
export * from './writer.js';

export interface FreshnessReport {
  readonly state: FreshnessState;
  readonly baseState: Exclude<FreshnessState, 'updating'>;
  readonly anchors: readonly AnchorValidation[];
  readonly notices: readonly string[];
  readonly mount?: { readonly state: 'confirmed' | 'unknown' | 'changed'; readonly snapshotSha256: string };
}
export interface FreshnessConfig { anchors: OkfAnchor[]; conflicted: boolean; invalid: boolean; expires: number | null; invalidDeadline: boolean; sha256: string; pitfall: boolean; shared: boolean; relPath: string; layer: 'L2' | 'L3' | null; status: string | null; overrides: string | null; superseded: boolean; replacementTarget?:string|null; appliesTo: readonly string[]; declared: DeclaredProvenance }
interface Row { id: number; pack_id: string; concept_id: string; rel_path: string; config_json: string; report_json: string | null }
export function registerFreshness(db: Database.Database, id: number | bigint, document: OkfDocument): void {
  const time = deadline(document.frontmatter.stale_after);
  const config: FreshnessConfig = { anchors: [...document.console.anchors], conflicted: document.console.conflicted,
    expires: time.expires, invalidDeadline: time.invalid, sha256: document.sha256, pitfall: document.type?.toLowerCase() === 'pitfall',
    shared: document.console.layer === 'L3', relPath: document.relPath,
    layer: document.console.layer === 'L2' || document.console.layer === 'L3' ? document.console.layer : null,
    status: document.status, overrides: document.console.overrides, superseded: document.supersededBy !== null, appliesTo: document.console.appliesTo,
    replacementTarget:document.supersededBy?.kind==='concept'?normalizeConceptId(document.supersededBy.conceptId):null,
    declared: declaredProvenance(document.key![0], document.relPath, document.frontmatter.sources),
    invalid: document.console.conflicted || document.warnings.some(w => w.code === 'invalid-anchor' || w.code === 'invalid-anchors') };
  db.prepare('INSERT INTO node_freshness(node_id, config_json) VALUES (?, ?)').run(id, JSON.stringify(config));
}
export function refreshFreshness(db: Database.Database, sources?: AnchorSourcePort, evidence?: KnowledgeEvidencePort,
  captured?: ReadonlyMap<string, FreshnessConfig>): void {
  const now = Date.now();
  const rows = db.prepare('SELECT n.id, n.pack_id, n.concept_id, n.rel_path, f.config_json, f.report_json FROM nodes n JOIN node_freshness f ON f.node_id=n.id').all() as Row[];
  const save = db.prepare('UPDATE node_freshness SET state=?, report_json=? WHERE node_id=?');
  const reports = new Map<string, FreshnessReport>();
  const conflictedIds = new Set<number>();
  const identity = (pack: string, id: string) => JSON.stringify([pack, id]);
  const updating = new Set((db.prepare(`SELECT n.id FROM nodes n JOIN preserved.write_scopes s
    ON s.pack_id=n.pack_id AND s.rel_path=n.rel_path`).all() as { id: number }[]).map(row => row.id));
  const contents = new Map<string, string | null>();
  const approved = evidence?.read();
  const pendingKeys=new Set((approved?.updating??[]).map(([packId,path])=>identity(packId,path)));
  for(const row of rows)if(pendingKeys.has(identity(row.pack_id,row.rel_path)))updating.add(row.id);
  const confirmations = approved?.contents ?? [];
  const confirmationsByKey = new Map<string, KnowledgeContentConfirmation[]>();
  for (const confirmation of confirmations) {
    if (!confirmation || !Array.isArray(confirmation.key) || typeof confirmation.key[0] !== 'string' || typeof confirmation.key[1] !== 'string') continue;
    const key = identity(confirmation.key[0], normalizeConceptId(confirmation.key[1]));
    const values = confirmationsByKey.get(key) ?? []; values.push(confirmation); confirmationsByKey.set(key, values);
  }
  const configurations = new Map(rows.map(row => [row.id, captured?.get(identity(row.pack_id, row.rel_path)) ?? JSON.parse(row.config_json) as FreshnessConfig]));
  const byKey=new Map(rows.map(row=>[identity(row.pack_id,row.concept_id),configurations.get(row.id)!]));
  const replacementUnknown=(packId:string,conceptId:string):boolean=>{
    const seen=new Set<string>();let current=conceptId;
    for(let hops=0;hops<=5;hops++){
      if(seen.has(current))return true;seen.add(current);const config=byKey.get(identity(packId,current));
      if(!config)return true;if(!config.superseded)return false;
      if(config.status!=='deprecated'||!config.replacementTarget||hops===5)return true;current=config.replacementTarget;
    }
    return true;
  };
  const sharedPacks = [...new Set(rows.filter(row => configurations.get(row.id)!.shared).map(row => row.pack_id))];
  const sourceHashes = new Map<string, string | null>();
  const mounts = readMountEvidence(db, sharedPacks, evidence, approved?.mounts ?? [], sources, sourceHashes);
  for (const row of rows) {
    const config = configurations.get(row.id)!;
    if (config.conflicted) conflictedIds.add(row.id);
    // Only anchor validation needs the previous relocated line positions.
    const previous = config.anchors.length && row.report_json ? JSON.parse(row.report_json) as FreshnessReport : null;
    const anchors = config.anchors.map((anchor, i) => {
      const key = identity(row.pack_id, anchor.path);
      if (!contents.has(key)) contents.set(key, sources?.read(row.pack_id, anchor.path) ?? null);
      return validateAnchor(anchor, contents.get(key)!, previous?.anchors[i]?.lines);
    });
    const expired = config.expires !== null && config.expires <= now;
    const mount = config.shared ? mounts.get(row.pack_id) : undefined;
    const confirmation = mount?.confirmation;
    const file = confirmation?.snapshot.files.find(value => value.relPath === config.relPath);
    const fallback = confirmation && file ? { approvalRef: confirmation.approvalRef, key: [row.pack_id, row.concept_id] as const,
      context: confirmation.context, sha256: file.sha256, dependencies: confirmation.dependencies } : undefined;
    const content = contentEvidence({ key: [row.pack_id, row.concept_id], sha256: config.sha256, pitfall: config.pitfall,
      port: evidence, confirmations: confirmationsByKey.get(identity(row.pack_id, row.concept_id)) ?? [], sources, sourceHashes, fallback, declared: config.declared });
    const missingBaseline = (!anchors.length || config.pitfall || config.declared.invalid || config.declared.dependencies.length > 0) && !content;
    const unknownReplacement=config.superseded&&replacementUnknown(row.pack_id,row.concept_id);
    const baseState = config.conflicted || unknownReplacement ? 'unknown' : expired || mount?.state === 'changed' || content?.state === 'stale' || anchors.some(a => a.state === 'stale') ? 'stale'
      : config.invalid || config.invalidDeadline || mount?.state === 'unknown' || missingBaseline || content?.state === 'unknown' || anchors.some(a => a.state === 'unknown') ? 'unknown' : 'fresh';
    const notices = [...(config.conflicted ? ['Conflicting extension or source-anchor baselines'] : []),
      ...(unknownReplacement?['Replacement chain unknown: missing, cyclic, invalid or beyond max_hops=5']:[]),
      ...(config.invalid ? ['Invalid anchor baseline'] : []), ...(!anchors.length && !content ? ['No anchor validation baseline'] : []),
      ...(config.pitfall && !content ? ['Pitfall requires confirmed source and environment evidence'] : []), ...(content?.notices ?? []),
      ...(mount?.notices ?? []),
      ...anchors.flatMap(a => a.notice ? [a.notice] : []), ...(expired ? ['stale_after deadline has expired'] : []),
      ...(config.invalidDeadline ? ['Invalid stale_after deadline'] : [])];
    const report: FreshnessReport = { state: updating.has(row.id) ? 'updating' : baseState, baseState, anchors, notices,
      ...(mount ? { mount: { state: mount.state, snapshotSha256: mount.snapshotSha256 } } : {}) };
    reports.set(identity(row.pack_id, row.concept_id), report);
  }
  const edges = new Map([...new Set(rows.map(row => row.pack_id))].map(pack => [pack, graphEdges(db, pack)]));
  for (const row of rows) {
    const own = reports.get(identity(row.pack_id, row.concept_id))!;
    const packEdges = edges.get(row.pack_id)!;
    if (!packEdges.has(row.concept_id)) {
      const report = conflictedIds.has(row.id) ? { ...own, state: 'unknown' as const } : own;
      const json = JSON.stringify(report);
      if (json !== row.report_json) save.run(report.state, json, row.id);
      continue;
    }
    const walk = walkGraph(row.concept_id, packEdges, 5);
    const upstream = walk.ids.slice(1).map(id => reports.get(identity(row.pack_id, id)));
    const state = conflictedIds.has(row.id) || walk.truncated ? 'unknown'
      : own.state === 'updating' || upstream.some(r => r?.state === 'updating') ? 'updating'
      : own.baseState === 'stale' || upstream.some(r => r?.baseState === 'stale') ? 'stale'
      : upstream.some(r => !r || r.baseState === 'unknown') ? 'unknown' : own.baseState;
    const report: FreshnessReport = { ...own, state, notices: [...own.notices,
      ...(upstream.some(r => r?.baseState === 'stale') ? ['Upstream dependency is stale'] : []),
      ...(upstream.some(r => r?.state === 'updating') ? ['Upstream dependency is updating'] : []),
      ...(upstream.some(r => !r) ? ['Dependency is missing from this pack'] : []),
      ...(walk.truncated ? ['Freshness propagation truncated at max_hops=5'] : [])] };
    const json = JSON.stringify(report);
    if (json !== row.report_json) save.run(state, json, row.id);
  }
  applyUpdating(db);
}
export function readFreshness(db: Database.Database, key: readonly [string, string]): FreshnessReport | null {
  const row = db.prepare('SELECT f.report_json FROM nodes n JOIN node_freshness f ON n.id=f.node_id WHERE n.pack_id=? AND n.concept_id=?').get(...key) as { report_json: string } | undefined;
  return row ? freezeValue(JSON.parse(row.report_json) as FreshnessReport) : null;
}
