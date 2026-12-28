import type Database from 'better-sqlite3';
import type { OkfDocument } from '../okf/index.js';
import { trustFromVerifications, type OkfVerification } from '../okf/trust.js';
import { freezeValue } from '../okf/values.js';

interface TrustBaseline {
  source_sha256: string;
  events_json: string;
  blocked_events_json: string;
}
const eventKey = (event: OkfVerification) => JSON.stringify([event.by, event.at]);
/** Retained observation of producer metadata; never a record of Vane execution or approval. */
export function registerIndexedTrust(db: Database.Database, document: OkfDocument): void {
  const previous = db.prepare('SELECT * FROM preserved.declared_trust WHERE pack_id=? AND concept_id=?')
    .get(...document.key!) as TrustBaseline | undefined;
  const blocked = new Set<string>(previous ? JSON.parse(previous.blocked_events_json) as string[] : []);
  if (previous && previous.source_sha256 !== document.sha256) {
    for (const event of JSON.parse(previous.events_json) as OkfVerification[]) blocked.add(eventKey(event));
  }
  db.prepare('INSERT OR REPLACE INTO preserved.declared_trust VALUES (?, ?, ?, ?, ?)')
    .run(...document.key!, document.sha256, JSON.stringify(document.trust.currentVerifications), JSON.stringify([...blocked]));
}
export function withIndexedTrust(db: Database.Database, document: OkfDocument): OkfDocument {
  const row = db.prepare('SELECT blocked_events_json FROM preserved.declared_trust WHERE pack_id=? AND concept_id=?')
    .get(...document.key!) as Pick<TrustBaseline, 'blocked_events_json'> | undefined;
  if (!row) return document;
  const blocked = new Set<string>(JSON.parse(row.blocked_events_json) as string[]);
  const events = document.trust.currentVerifications.filter(event => !blocked.has(eventKey(event)));
  return freezeValue({ ...document, trust: trustFromVerifications(events) });
}
