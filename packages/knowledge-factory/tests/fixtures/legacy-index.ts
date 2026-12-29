/** Test-only legacy producer. Production retains historical recovery reads only. */
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { openKnowledgeIndex, type KnowledgeIndex } from '../../src/store/index.js';
import type { KnowledgeWritePort } from '../../src/freshness/writer.js';
import { writeBatchApi, type WriteBatchPort } from './legacy-batches.js';
import { attachPreservedState } from '../../src/store/preserved.js';
import { captureRecheck } from '../../src/freshness/recheck.js';
import { refreshFreshness } from '../../src/freshness/index.js';
import { parseOkfDocument } from '../../src/okf/index.js';
import { registerFreshness } from '../../src/freshness/index.js';
import { registerIndexedTrust } from '../../src/store/trust.js';
import { tokenize } from '../../src/search/index.js';
import { normalizeConceptId } from '../../src/okf/paths.js';

export function openLegacyIndexFixture(options: Parameters<typeof openKnowledgeIndex>[0] & { readonly writer?: KnowledgeWritePort }): KnowledgeIndex & Omit<WriteBatchPort,'getWriteBatchResult'> {
  const index = openKnowledgeIndex(options);
  const db = new Database(join(options.cacheDirectory, 'knowledge-index.db'));
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    const preserved = attachPreservedState(db, options.cacheDirectory, options.sources.roots ?? []);
    const remove=(packId:string,path:string)=>{
      db.prepare('DELETE FROM nodes_fts WHERE rowid IN (SELECT id FROM nodes WHERE pack_id=? AND rel_path=?)').run(packId,path);
      db.prepare('DELETE FROM nodes WHERE pack_id=? AND rel_path=?').run(packId,path);
      db.prepare('DELETE FROM file_hashes WHERE pack_id=? AND rel_path=?').run(packId,path);
    };
    const legacy = writeBatchApi(db, preserved, options.writer, (inputs,removed=[]) => {
      for(const [packId,path] of removed)remove(packId,path);
      for(const input of inputs){
        const document=parseOkfDocument(input);remove(input.packId,document.relPath);
        if(document.conceptId!==null){
          const result=db.prepare('INSERT INTO nodes(pack_id,concept_id,rel_path,source,sha256) VALUES (?,?,?,?,?)')
            .run(input.packId,document.conceptId,document.relPath,document.source,document.sha256);
          registerFreshness(db,result.lastInsertRowid,document);registerIndexedTrust(db,document);
          db.prepare('INSERT INTO nodes_fts(rowid,text) VALUES (?,?)').run(result.lastInsertRowid,tokenize(`${document.conceptId}\n${document.source}`).join(' '));
          for(const relation of document.console.relations)if(relation.target.kind==='concept')db.prepare('INSERT OR IGNORE INTO edges(source_id,type,target_id) VALUES (?,?,?)')
            .run(result.lastInsertRowid,relation.type,normalizeConceptId(relation.target.conceptId));
        }
        db.prepare('INSERT INTO file_hashes VALUES (?,?,?)').run(input.packId,document.relPath,document.sha256);
      }
    }, () => {
      const snapshot = captureRecheck(db, options.sources.read().map(input=>({...input,sha256:parseOkfDocument(input).sha256})), options.anchorSources, options.evidence);
      return () => refreshFreshness(db, snapshot.sources, snapshot.evidence, snapshot.configurations);
    });
    return Object.freeze({ ...index, ...legacy,
      getWriteBatchResult: index.getWriteBatchResult,
      commitWriteBatch: (...args: Parameters<WriteBatchPort['commitWriteBatch']>) => {
        const result = legacy.commitWriteBatch(...args); index.refresh(); return result;
      },
      close: () => { db.close(); index.close(); },
    });
  } catch (error) { db.close(); index.close(); throw error; }
}
