import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeclarationFile, parseDeclaredFacts, type ProjectDeclaredFact } from '../discovery/facts.js';
import { freezeValue } from '../okf/values.js';

export interface ProjectFactsPort {
  readonly projectId: string;
  readonly roots: readonly string[];
  /** A complete, current snapshot of known top-level declaration bytes. Failures must throw. */
  readonly read: () => ReadonlyMap<string, Uint8Array>;
}
export interface ProjectFactHit extends ProjectDeclaredFact {
  readonly projectId: string;
  readonly state: 'fresh' | 'stale' | 'unknown';
  readonly exclusionReasons: readonly string[];
}
export interface FactLookupBudget {
  readonly mode?: 'default' | 'inspect';
  readonly limit?: number;
  readonly kind?: ProjectDeclaredFact['kind'];
}
export interface FactLookupResult {
  readonly facts: readonly ProjectFactHit[];
  readonly warnings: readonly string[];
}
export function directoryProjectFacts(projectId: string, directory: string): ProjectFactsPort {
  if (!projectId.trim()) throw new Error('Explicit project fact identity is required');
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Project fact root must be a physical directory');
  const root = realpathSync(directory);
  return Object.freeze({ projectId, roots: Object.freeze([root]), read: () => {
    if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new Error('Project fact root changed');
    const snapshots = new Map<string, Uint8Array>();
    for (const path of readdirSync(root).filter(isDeclarationFile).sort()) {
      const file = join(root, path), current = lstatSync(file);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink > 1) throw new Error('Project facts refuse unknown links or aliases');
      snapshots.set(path, readFileSync(file));
    }
    return snapshots;
  } });
}
export function refreshProjectFacts(db: Database.Database, port?: ProjectFactsPort): void {
  // Only parsed declarations enter this disposable table, never approvals or Run observations.
  const facts = port ? parseDeclaredFacts(port.read()) : [];
  db.prepare('DELETE FROM project_facts').run();
  if (!port) return;
  const insert = db.prepare('INSERT INTO project_facts(project_id, id, level, fact_json) VALUES (?, ?, ?, ?)');
  for (const fact of facts) insert.run(port.projectId, fact.id, 'declared', JSON.stringify(fact));
}
export function lookupFacts(db: Database.Database, port: ProjectFactsPort | undefined, query = '', budget: FactLookupBudget = {}): FactLookupResult {
  const limit = budget.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Fact limit must be 1..100');
  if (budget.mode && budget.mode !== 'default' && budget.mode !== 'inspect') throw new Error('Unknown fact lookup mode');
  if (query.length > 512 || query.includes('\0')) throw new RangeError('Fact query exceeds 512 UTF-16 units or contains NUL');
  if (!port) return freezeValue({ facts: [], warnings: [] });
  const warnings: string[] = [];
  let current: Map<string, string> | null;
  try { current = new Map([...port.read()].filter(([path]) => isDeclarationFile(path))
    .map(([path, bytes]) => [path, createHash('sha256').update(bytes).digest('hex')])); }
  catch { current = null; warnings.push('Current declaration dependencies are unavailable'); }
  const text = query.trim().toLowerCase();
  const rows = db.prepare('SELECT fact_json FROM project_facts WHERE project_id=? ORDER BY id COLLATE BINARY')
    .all(port.projectId) as { fact_json: string }[];
  const hits = rows.map(row => JSON.parse(row.fact_json) as ProjectDeclaredFact)
    .filter(fact => (!budget.kind || fact.kind === budget.kind) && `${fact.id}\n${fact.value}`.toLowerCase().includes(text))
    .map(fact => {
      const reasons: string[] = [];
      if (!current) reasons.push('dependencies:unknown');
      else {
        const paths = new Set(fact.dependencies.map(dependency => dependency.path));
        for (const dependency of fact.dependencies) {
          if (!current.has(dependency.path)) reasons.push(`dependency:missing:${dependency.path}`);
          else if (current.get(dependency.path) !== dependency.sha256) reasons.push(`dependency:changed:${dependency.path}`);
        }
        for (const path of current.keys()) if (!paths.has(path)) reasons.push(`dependency:added:${path}`);
      }
      return { ...fact, projectId: port.projectId, state: !current ? 'unknown' as const : reasons.length ? 'stale' as const : 'fresh' as const,
        exclusionReasons: reasons };
    }).filter(fact => budget.mode === 'inspect' || !fact.exclusionReasons.length).slice(0, limit);
  return freezeValue({ facts: hits, warnings });
}
