import type Database from 'better-sqlite3';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { assertExternalCache, assertWithinCache } from './sources.js';

/** Resume incomplete copies without overwriting either version of conflicting evidence. */
function copyLegacyBackups(source: string, destination: string, cacheDirectory: string, preservedDirectory: string): void {
  assertWithinCache(source, cacheDirectory); assertWithinCache(destination, preservedDirectory);
  const original = lstatSync(source);
  const existing = existsSync(destination) ? lstatSync(destination) : undefined;
  if (original.isSymbolicLink() || existing?.isSymbolicLink()) throw new Error('Legacy recovery backups refuse symbolic links');
  if (original.isDirectory()) {
    if (existing && !existing.isDirectory()) throw new Error('Conflicting legacy recovery backup directory');
    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(source)) copyLegacyBackups(join(source, entry), join(destination, entry), cacheDirectory, preservedDirectory);
    return;
  }
  if (!original.isFile() || original.nlink > 1 || existing && (!existing.isFile() || existing.nlink > 1)) {
    throw new Error('Legacy recovery backups require regular unaliased files');
  }
  const bytes = readFileSync(source);
  if (existing) {
    if (!bytes.equals(readFileSync(destination))) throw new Error('Conflicting preserved recovery backup; both versions retained');
  } else writeFileSync(destination, bytes, { flag: 'wx' });
}

/** Compatibility recovery and retired review observations are not disposable index data. */
export function attachPreservedState(db: Database.Database, cacheDirectory: string, roots: readonly string[]): string {
  const directory = join(dirname(resolve(cacheDirectory)), `${basename(resolve(cacheDirectory))}.preserved`);
  assertExternalCache(directory, [...roots, cacheDirectory]);
  assertExternalCache(join(directory, 'knowledge-preserved.db'), [...roots, cacheDirectory]);
  mkdirSync(directory, { recursive: true });
  db.prepare('ATTACH DATABASE ? AS preserved').run(join(directory, 'knowledge-preserved.db'));
  db.pragma('preserved.journal_mode = WAL');
  db.pragma('preserved.synchronous = FULL');
  if (process.platform === 'darwin') db.pragma('fullfsync = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS preserved.declared_trust (
      pack_id TEXT NOT NULL COLLATE BINARY, concept_id TEXT NOT NULL COLLATE BINARY,
      source_sha256 TEXT NOT NULL, events_json TEXT NOT NULL, blocked_events_json TEXT NOT NULL,
      PRIMARY KEY(pack_id, concept_id)
    );
    CREATE TABLE IF NOT EXISTS preserved.write_batches (
      id TEXT PRIMARY KEY, pack_id TEXT NOT NULL COLLATE BINARY,
      paths_json TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT
    );
    CREATE TABLE IF NOT EXISTS preserved.write_scopes (
      batch_id TEXT NOT NULL REFERENCES write_batches(id),
      pack_id TEXT NOT NULL COLLATE BINARY, rel_path TEXT NOT NULL COLLATE BINARY,
      path_key TEXT NOT NULL UNIQUE, PRIMARY KEY(pack_id, rel_path)
    );
    CREATE TABLE IF NOT EXISTS preserved.migrations (id TEXT PRIMARY KEY);
  `);
  const migration = 'legacy-cache-v1';
  if (!db.prepare('SELECT id FROM preserved.migrations WHERE id=?').get(migration)) {
    const legacyBackups = join(cacheDirectory, 'write-batches');
    const backups = join(directory, 'write-batches');
    if (existsSync(legacyBackups)) {
      copyLegacyBackups(legacyBackups, backups, cacheDirectory, directory);
    }
    db.transaction(() => {
      for (const table of ['declared_trust', 'write_batches', 'write_scopes']) {
        if (db.prepare('SELECT name FROM main.sqlite_master WHERE type=? AND name=?').get('table', table)) {
          db.exec(`INSERT OR IGNORE INTO preserved.${table} SELECT * FROM main.${table}`);
        }
      }
      const records = db.prepare('SELECT id, result_json FROM preserved.write_batches WHERE result_json IS NOT NULL').all() as { id: string; result_json: string }[];
      const save = db.prepare('UPDATE preserved.write_batches SET result_json=? WHERE id=?');
      for (const row of records) {
        const result = JSON.parse(row.result_json) as { evidenceDirectory?: string };
        if (result.evidenceDirectory === join(legacyBackups, row.id)) {
          result.evidenceDirectory = join(backups, row.id); save.run(JSON.stringify(result), row.id);
        }
      }
      db.prepare('INSERT INTO preserved.migrations VALUES (?)').run(migration);
    })();
  }
  return directory;
}
