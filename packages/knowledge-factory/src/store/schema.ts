import type Database from 'better-sqlite3';

export function initializeSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS nodes (
      id INTEGER PRIMARY KEY, pack_id TEXT NOT NULL COLLATE BINARY,
      concept_id TEXT NOT NULL COLLATE BINARY, rel_path TEXT NOT NULL,
      source TEXT NOT NULL, sha256 TEXT NOT NULL,
      UNIQUE(pack_id, concept_id)
    );
    CREATE TABLE IF NOT EXISTS edges (
      source_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      type TEXT NOT NULL, target_id TEXT NOT NULL,
      PRIMARY KEY(source_id, type, target_id)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(text, tokenize='unicode61');
    CREATE TABLE IF NOT EXISTS file_hashes (
      pack_id TEXT NOT NULL COLLATE BINARY, rel_path TEXT NOT NULL COLLATE BINARY,
      sha256 TEXT NOT NULL, PRIMARY KEY(pack_id, rel_path)
    );
    CREATE TABLE IF NOT EXISTS declared_trust (
      pack_id TEXT NOT NULL COLLATE BINARY, concept_id TEXT NOT NULL COLLATE BINARY,
      source_sha256 TEXT NOT NULL, events_json TEXT NOT NULL, blocked_events_json TEXT NOT NULL,
      PRIMARY KEY(pack_id, concept_id)
    );
    CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_facts (
      project_id TEXT NOT NULL COLLATE BINARY, id TEXT NOT NULL COLLATE BINARY,
      level TEXT NOT NULL CHECK(level = 'declared'), fact_json TEXT NOT NULL,
      PRIMARY KEY(project_id, id)
    );
    CREATE TABLE IF NOT EXISTS node_freshness (
      node_id INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
      config_json TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'unknown', report_json TEXT
    );
    CREATE TABLE IF NOT EXISTS write_batches (
      id TEXT PRIMARY KEY, pack_id TEXT NOT NULL COLLATE BINARY,
      paths_json TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT
    );
    CREATE TABLE IF NOT EXISTS write_scopes (
      batch_id TEXT NOT NULL REFERENCES write_batches(id),
      pack_id TEXT NOT NULL COLLATE BINARY, rel_path TEXT NOT NULL COLLATE BINARY,
      path_key TEXT NOT NULL UNIQUE, PRIMARY KEY(pack_id, rel_path)
    );
  `);
}
