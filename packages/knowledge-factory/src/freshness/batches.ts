import type Database from 'better-sqlite3';
import type { FreshnessReport } from './index.js';

/** Preserve historical batch exclusions without a production mutation entry point. */
export function applyUpdating(db: Database.Database): void {
  const rows = db.prepare(`SELECT f.node_id, f.report_json FROM node_freshness f JOIN nodes n ON n.id=f.node_id
    JOIN preserved.write_scopes s ON s.pack_id=n.pack_id AND s.rel_path=n.rel_path`).all() as { node_id: number; report_json: string }[];
  const save = db.prepare('UPDATE node_freshness SET state=?, report_json=? WHERE node_id=?');
  for (const row of rows) {
    const report = JSON.parse(row.report_json) as FreshnessReport;
    save.run('updating', JSON.stringify({ ...report, state: 'updating' }), row.node_id);
  }
}
