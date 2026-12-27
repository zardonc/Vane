import type Database from 'better-sqlite3';
import type { OkfDocument } from '../okf/index.js';
import type { OkfAnchor } from '../okf/console.js';
import { validateAnchor, type AnchorSourcePort, type AnchorValidation, type FreshnessState } from './anchors.js';
import { graphEdges, walkGraph } from '../graph/index.js';
import { freezeValue } from '../okf/values.js';
import { applyUpdating } from './batches.js';
import { deadline } from './deadline.js';
export * from './anchors.js';
export * from './writer.js';
export type { WriteBatch, WriteBatchDocument, WriteBatchResult, WriteBatchPort } from './batches.js';

export interface FreshnessReport {
  readonly state: FreshnessState;
  readonly baseState: Exclude<FreshnessState, 'updating'>;
  readonly anchors: readonly AnchorValidation[];
  readonly notices: readonly string[];
}
interface FreshnessConfig { anchors: OkfAnchor[]; conflicted: boolean; invalid: boolean; expires: number | null; invalidDeadline: boolean }
interface Row { id: number; pack_id: string; concept_id: string; config_json: string; report_json: string | null }
export function registerFreshness(db: Database.Database, id: number | bigint, document: OkfDocument): void {
  const time = deadline(document.frontmatter.stale_after);
  const config: FreshnessConfig = { anchors: [...document.console.anchors], conflicted: document.console.conflicted,
    expires: time.expires, invalidDeadline: time.invalid,
    invalid: document.console.conflicted || document.warnings.some(w => w.code === 'invalid-anchor' || w.code === 'invalid-anchors') };
  db.prepare('INSERT INTO node_freshness(node_id, config_json) VALUES (?, ?)').run(id, JSON.stringify(config));
}
export function refreshFreshness(db: Database.Database, sources?: AnchorSourcePort): void {
  const now = Date.now();
  const rows = db.prepare('SELECT n.id, n.pack_id, n.concept_id, f.config_json, f.report_json FROM nodes n JOIN node_freshness f ON f.node_id=n.id').all() as Row[];
  const save = db.prepare('UPDATE node_freshness SET state=?, report_json=? WHERE node_id=?');
  const reports = new Map<string, FreshnessReport>();
  const conflictedIds = new Set<number>();
  const identity = (pack: string, id: string) => JSON.stringify([pack, id]);
  const contents = new Map<string, string | null>();
  for (const row of rows) {
    const config = JSON.parse(row.config_json) as FreshnessConfig;
    if (config.conflicted) conflictedIds.add(row.id);
    const previous = row.report_json ? JSON.parse(row.report_json) as FreshnessReport : null;
    const anchors = config.anchors.map((anchor, i) => {
      const key = identity(row.pack_id, anchor.path);
      if (!contents.has(key)) contents.set(key, sources?.read(row.pack_id, anchor.path) ?? null);
      return validateAnchor(anchor, contents.get(key)!, previous?.anchors[i]?.lines);
    });
    const expired = config.expires !== null && config.expires <= now;
    const baseState = config.conflicted ? 'unknown' : expired || anchors.some(a => a.state === 'stale') ? 'stale'
      : config.invalid || config.invalidDeadline || !anchors.length || anchors.some(a => a.state === 'unknown') ? 'unknown' : 'fresh';
    const notices = [...(config.conflicted ? ['Conflicting extension or source-anchor baselines'] : []),
      ...(config.invalid ? ['Invalid anchor baseline'] : []), ...(!anchors.length ? ['No anchor validation baseline'] : []),
      ...anchors.flatMap(a => a.notice ? [a.notice] : []), ...(expired ? ['stale_after deadline has expired'] : []),
      ...(config.invalidDeadline ? ['Invalid stale_after deadline'] : [])];
    const report: FreshnessReport = { state: baseState, baseState, anchors, notices };
    reports.set(identity(row.pack_id, row.concept_id), report);
  }
  const edges = new Map([...new Set(rows.map(row => row.pack_id))].map(pack => [pack, graphEdges(db, pack)]));
  for (const row of rows) {
    const own = reports.get(identity(row.pack_id, row.concept_id))!;
    const walk = walkGraph(row.concept_id, edges.get(row.pack_id)!, 5);
    const upstream = walk.ids.slice(1).map(id => reports.get(identity(row.pack_id, id)));
    const state = conflictedIds.has(row.id) ? 'unknown' : own.baseState === 'stale' || upstream.some(r => r?.baseState === 'stale') ? 'stale'
      : upstream.some(r => !r || r.baseState === 'unknown') ? 'unknown' : own.baseState;
    const report: FreshnessReport = { ...own, state, notices: [...own.notices,
      ...(upstream.some(r => r?.baseState === 'stale') ? ['Upstream dependency is stale'] : []),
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
