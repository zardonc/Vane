import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseOkfDocument, type OkfDocumentInput } from '../okf/index.js';
import { normalizeDocumentPath } from '../okf/paths.js';
import { freezeValue } from '../okf/values.js';
import type { KnowledgeWritePort } from './writer.js';
import type { FreshnessReport } from './index.js';
import { assertWithinCache } from '../store/sources.js';

export interface WriteBatch {
  readonly id: string;
  readonly packId: string;
  readonly paths: readonly string[];
}
export interface WriteBatchDocument {
  readonly path: string;
  readonly content: string;
  /** Exact UTF-8 file bytes, not normalized anchor hash; null explicitly expects a new file. */
  readonly base_sha256: string | null;
}
export interface WriteBatchResult {
  readonly status: 'committed' | 'conflict' | 'rolled_back' | 'recovery_required' | 'aborted';
  readonly written: readonly string[];
  readonly error?: string;
  readonly evidenceDirectory?: string;
}
export interface WriteBatchPort {
  readonly hasPendingWrite: (packId:string,path:string,physicalPath?:string) => boolean;
  readonly beginWriteBatch: (scope: { readonly packId: string; readonly paths: readonly string[] }) => WriteBatch;
  readonly commitWriteBatch: (batch: WriteBatch, documents: readonly WriteBatchDocument[]) => WriteBatchResult;
  readonly abortWriteBatch: (batch: WriteBatch) => WriteBatchResult;
  readonly getWriteBatchResult: (id: string) => WriteBatchResult | null;
}
interface BatchRow { pack_id: string; paths_json: string; status: string; result_json: string | null }
export function applyUpdating(db: Database.Database): void {
  const rows = db.prepare(`SELECT f.node_id, f.report_json FROM node_freshness f JOIN nodes n ON n.id=f.node_id
    JOIN preserved.write_scopes s ON s.pack_id=n.pack_id AND s.rel_path=n.rel_path`).all() as { node_id: number; report_json: string }[];
  const save = db.prepare('UPDATE node_freshness SET state=?, report_json=? WHERE node_id=?');
  for (const row of rows) {
    const report = JSON.parse(row.report_json) as FreshnessReport;
    save.run('updating', JSON.stringify({ ...report, state: 'updating' }), row.node_id);
  }
}
const hash = (value: Uint8Array | null) => value === null ? null : createHash('sha256').update(value).digest('hex');
export function writeBatchApi(db: Database.Database, cacheDirectory: string, writer: KnowledgeWritePort | undefined,
  update: (inputs: readonly OkfDocumentInput[], removed?: readonly (readonly [string, string])[]) => void,
  prepareReconcile: () => () => void): WriteBatchPort {
  const requireWriter = () => { if (!writer) throw new Error('Explicit writer is required'); return writer; };
  const active = (batch: WriteBatch): BatchRow => {
    const row = db.prepare('SELECT * FROM preserved.write_batches WHERE id=?').get(batch.id) as BatchRow | undefined;
    if (!row || row.pack_id !== batch.packId || row.paths_json !== JSON.stringify(batch.paths) || row.status !== 'active') {
      throw new Error('Write batch is not active or handle does not match explicit scope');
    }
    return row;
  };
  const finish = (batch: WriteBatch, result: WriteBatchResult, reconcile: () => void) => {
    db.prepare('UPDATE preserved.write_batches SET status=?, result_json=? WHERE id=?').run(result.status, JSON.stringify(result), batch.id);
    db.prepare('DELETE FROM preserved.write_scopes WHERE batch_id=?').run(batch.id);
    reconcile();
    return freezeValue(result);
  };
  return {
    hasPendingWrite:(packId,path,physicalPath)=>!!db.prepare('SELECT 1 FROM preserved.write_scopes WHERE (pack_id=? AND rel_path=?) OR path_key=?').get(packId,path,physicalPath??''),
    beginWriteBatch: (scope: { readonly packId: string; readonly paths: readonly string[] }): WriteBatch => {
      const port = requireWriter();
      if (!scope.packId || !scope.paths.length) throw new Error('Write batch needs explicit nonempty pack/path scope');
      const paths = scope.paths.map(path => {
        if (path !== normalizeDocumentPath(path)) throw new Error('Batch paths must be canonical');
        return path;
      });
      if (new Set(paths).size !== paths.length) throw new Error('Duplicate write scope path');
      const keys = paths.map(path => port.pathKey(scope.packId, path));
      if (new Set(keys).size !== keys.length) throw new Error('Overlapping physical write scope');
      const reconcile = prepareReconcile();
      return db.transaction(() => {
        const locked = db.prepare('SELECT batch_id FROM preserved.write_scopes WHERE path_key=?');
        if (keys.some(key => locked.get(key))) throw new Error('Overlapping write scope is locked');
        const batch = freezeValue({ id: randomUUID(), packId: scope.packId, paths });
        db.prepare('INSERT INTO preserved.write_batches(id, pack_id, paths_json, status) VALUES (?, ?, ?, ?)').run(batch.id, batch.packId, JSON.stringify(paths), 'active');
        const insert = db.prepare('INSERT INTO preserved.write_scopes VALUES (?, ?, ?, ?)');
        for (let i = 0; i < paths.length; i++) insert.run(batch.id, batch.packId, paths[i], keys[i]);
        reconcile(); return batch;
      }).immediate();
    },
    commitWriteBatch: (batch: WriteBatch, supplied: readonly WriteBatchDocument[]): WriteBatchResult => {
      active(batch); const port = requireWriter();
      const documents = supplied.map(d => {
        if (d.base_sha256 !== null && typeof d.base_sha256 !== 'string') throw new Error('Explicit base_sha256 or null is required');
        return { ...d, base_sha256: d.base_sha256?.toLowerCase() ?? null };
      });
      if (!documents.length) throw new Error('Commit needs caller-supplied documents');
      const paths = new Set<string>();
      const inputs = documents.map(document => {
        if (!batch.paths.includes(document.path) || paths.has(document.path)) throw new Error('Commit path is outside explicit scope or duplicated');
        paths.add(document.path); port.pathKey(batch.packId, document.path);
        if (document.base_sha256 !== null && !/^[a-f0-9]{64}$/i.test(document.base_sha256)) throw new Error('Invalid base_sha256');
        const input = { packId: batch.packId, relPath: document.path, source: document.content };
        const parsed = parseOkfDocument(input);
        if (!parsed.conceptId) throw new Error('Commit requires a valid OKF concept document');
        if (document.base_sha256 === null && Object.hasOwn(parsed.frontmatter, 'x_console')) {
          throw new Error('New knowledge extension writes must use x_vane');
        }
        return input;
      });
      const originals = documents.map(d => port.read(batch.packId, d.path));
      const prepareCurrent = () => {
        const current = documents.map(d => port.read(batch.packId, d.path));
        return () => update(documents.flatMap((d, i) => current[i] === null ? []
          : [{ packId: batch.packId, relPath: d.path, source: current[i]! }]),
        documents.flatMap((d, i) => current[i] === null ? [[batch.packId, d.path] as const] : []));
      };
      if (documents.some((d, i) => hash(originals[i]!) !== d.base_sha256?.toLowerCase() && !(originals[i] === null && d.base_sha256 === null))) {
        const indexCurrent = prepareCurrent(), reconcile = prepareReconcile();
        return db.transaction(() => {
          active(batch); indexCurrent(); return finish(batch, { status: 'conflict', written: [], error: 'base_sha256 conflict; no source writes' }, reconcile);
        }).immediate();
      }
      const evidenceDirectory = join(cacheDirectory, 'write-batches', batch.id);
      assertWithinCache(evidenceDirectory, cacheDirectory);
      mkdirSync(evidenceDirectory, { recursive: true });
      // Staging in preserved storage before source writes; originals remain recoverable after cache deletion.
      for (let i = 0; i < documents.length; i++) {
        const original = originals[i]; if (original !== null) writeFileSync(join(evidenceDirectory, `${i}.original`), original!);
        writeFileSync(join(evidenceDirectory, `${i}.staged`), documents[i]!.content, 'utf8');
      }
      writeFileSync(join(evidenceDirectory, 'manifest.json'), JSON.stringify({ packId: batch.packId,
        documents: documents.map((d, i) => ({ path: d.path, base_sha256: d.base_sha256, originalPresent: originals[i] !== null })) }, null, 2));
      const attempted: number[] = [];
      try {
          active(batch);
          // Recheck the full set after staging, and each document immediately before writing.
          if (documents.some(d => hash(port.read(batch.packId, d.path)) !== d.base_sha256)) throw new Error('base_sha256 changed during staging');
          for (let i = 0; i < documents.length; i++) {
            const d = documents[i]!;
            if (hash(port.read(batch.packId, d.path)) !== d.base_sha256) throw new Error('base_sha256 changed before write');
            attempted.push(i); port.write(batch.packId, d.path, Buffer.from(d.content, 'utf8'));
            if (hash(port.read(batch.packId, d.path)) !== hash(Buffer.from(d.content, 'utf8'))) throw new Error('Source bytes do not match committed document');
          }
          if (documents.some(d => hash(port.read(batch.packId, d.path)) !== hash(Buffer.from(d.content, 'utf8')))) {
            throw new Error('Document changed during multi-file commit');
          }
          const reconcile = prepareReconcile();
        return db.transaction(() => {
          active(batch); update(inputs);
          return finish(batch, { status: 'committed', written: documents.map(d => d.path) }, reconcile);
        }).immediate();
      } catch (error) {
          const current = db.prepare('SELECT status FROM preserved.write_batches WHERE id=?').get(batch.id) as { status: string };
          if (current.status !== 'active') return freezeValue({ status: 'conflict' as const, written: [], error: 'Batch already settled by another caller' });
          const failures: string[] = [];
          for (const i of [...attempted].reverse()) {
            const path = documents[i]!.path;
            try {
              if (originals[i] === null) {
                if (port.read(batch.packId, path) !== null) port.remove(batch.packId, path);
              } else port.write(batch.packId, path, originals[i]!);
              if (hash(port.read(batch.packId, path)) !== hash(originals[i]!)) throw new Error('Restored bytes differ from original', { cause: error });
            } catch (rollbackError) { failures.push(`${path}: ${String(rollbackError)}`); }
          }
          const recovery = (detail: string): WriteBatchResult => {
            let result: WriteBatchResult = { status: 'recovery_required', written: [], error: detail, evidenceDirectory };
            try { writeFileSync(join(evidenceDirectory, 'recovery.json'), JSON.stringify(result, null, 2)); }
            catch (evidenceError) { result = { ...result, error: `${detail}; recovery file failed: ${String(evidenceError)}; original staging manifest retained` }; }
            db.transaction(() => {
              db.prepare('UPDATE preserved.write_batches SET status=?, result_json=? WHERE id=?').run(result.status, JSON.stringify(result), batch.id);
              applyUpdating(db); // Keep locks and updating until explicit external recovery; never silently override.
            }).immediate();
            return freezeValue(result);
          };
          if (failures.length) return recovery(`${String(error)}; rollback failed: ${failures.join('; ')}`);
          try {
            const indexCurrent = prepareCurrent(), reconcile = prepareReconcile();
            return db.transaction(() => {
              indexCurrent(); return finish(batch, { status: attempted.length ? 'rolled_back' : 'conflict', written: [],
                error: String(error), evidenceDirectory }, reconcile);
            }).immediate();
          } catch (metadataError) { return recovery(`${String(error)}; originals restored but metadata reconciliation failed: ${String(metadataError)}`); }
      }
    },
    abortWriteBatch: (batch: WriteBatch): WriteBatchResult => {
      active(batch); const reconcile = prepareReconcile();
      return db.transaction(() => { active(batch); return finish(batch, { status: 'aborted', written: [] }, reconcile); }).immediate();
    },
    getWriteBatchResult: (id: string): WriteBatchResult | null => {
      const row = db.prepare('SELECT result_json FROM preserved.write_batches WHERE id=?').get(id) as { result_json: string | null } | undefined;
      return row?.result_json ? freezeValue(JSON.parse(row.result_json) as WriteBatchResult) : null;
    },
  };
}
