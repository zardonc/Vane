import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { FreshnessReport } from '../freshness/index.js';
import { normalizeConceptId } from '../okf/paths.js';
import { freezeValue } from '../okf/values.js';

export interface GraphNode {
  readonly key: readonly [string, string];
  readonly freshness: FreshnessReport;
}
export interface GraphTraversal {
  readonly nodes: readonly GraphNode[];
  readonly truncated: boolean;
  readonly notices: readonly string[];
}
export interface GraphQueryPort {
  readonly getNode: (key: readonly [string, string]) => GraphNode | null;
  readonly traverse: (key: readonly [string, string], options?: {
    readonly direction?: 'dependencies' | 'dependents'; readonly max_hops?: number;
  }) => GraphTraversal;
  readonly close: () => void;
}
interface NodeRow { concept_id: string; report_json: string }
interface EdgeRow { source: string; target: string }
export function graphEdges(db: Database.Database, packId: string, reverse = false): Map<string, string[]> {
  const rows = db.prepare(`SELECT n.concept_id AS source, e.target_id AS target FROM edges e JOIN nodes n ON n.id=e.source_id
    WHERE n.pack_id=? AND e.type IN ('depends_on','derived_from') ORDER BY n.concept_id COLLATE BINARY, e.target_id COLLATE BINARY`).all(packId) as EdgeRow[];
  const edges = new Map<string, string[]>();
  for (const row of rows) {
    const from = reverse ? row.target : row.source, to = reverse ? row.source : row.target;
    const list = edges.get(from) ?? []; if (!list.includes(to)) list.push(to); edges.set(from, list);
  }
  for (const list of edges.values()) list.sort();
  return edges;
}
export function walkGraph(start: string, edges: ReadonlyMap<string, readonly string[]>, maxHops: number): {
  ids: string[]; truncated: boolean;
} {
  const ids = [start], seen = new Set(ids), queue: { id: string; depth: number }[] = [{ id: start, depth: 0 }];
  let truncated = false;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { id, depth } = queue[cursor]!;
    for (const next of edges.get(id) ?? []) {
      if (seen.has(next)) continue;
      if (depth === maxHops) { truncated = true; continue; }
      seen.add(next); ids.push(next); queue.push({ id: next, depth: depth + 1 });
    }
  }
  return { ids, truncated };
}
/** SQLite only: separate readonly connection, no source adapter or writable handle exposed. */
export function openGraphQueryPort(options: { readonly cacheDirectory: string }): GraphQueryPort {
  const db = new Database(join(options.cacheDirectory, 'knowledge-index.db'), { readonly: true, fileMustExist: true });
  const getNode = (key: readonly [string, string]): GraphNode | null => {
    const row = db.prepare(`SELECT n.concept_id, f.report_json FROM nodes n JOIN node_freshness f ON f.node_id=n.id
      WHERE n.pack_id=? AND n.concept_id=?`).get(key[0], normalizeConceptId(key[1])) as NodeRow | undefined;
    return row ? freezeValue({ key: [key[0], normalizeConceptId(key[1])] as [string, string], freshness: JSON.parse(row.report_json) as FreshnessReport }) : null;
  };
  return Object.freeze({ getNode, traverse: (key: readonly [string, string], options: { direction?: 'dependencies' | 'dependents'; max_hops?: number } = {}) => {
    const max = options.max_hops ?? 5;
    if (!Number.isSafeInteger(max) || max < 0 || max > 100) throw new RangeError('max_hops must be 0..100');
    if (options.direction && !['dependencies', 'dependents'].includes(options.direction)) throw new Error('Invalid graph direction');
    return db.transaction(() => {
      if (!getNode(key)) return freezeValue({ nodes: [], truncated: false, notices: ['Concept is not indexed'] });
      const walk = walkGraph(normalizeConceptId(key[1]), graphEdges(db, key[0], options.direction === 'dependents'), max);
      const nodes: GraphNode[] = []; const notices: string[] = [];
      for (const id of walk.ids) {
        const node = getNode([key[0], id]);
        if (node) nodes.push(node); else notices.push(`Missing dependency: ${id}`);
      }
      if (walk.truncated) notices.push(`Graph traversal truncated at max_hops=${max}`);
      return freezeValue({ nodes, truncated: walk.truncated, notices });
    })();
  }, close: () => { db.close(); } });
}
