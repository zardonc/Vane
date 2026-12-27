import type Database from 'better-sqlite3';
import { withIndexedTrust } from '../store/trust.js';
import { parseOkfDocument, type OkfDocument } from '../okf/index.js';
import { readFreshness, type FreshnessReport } from '../freshness/index.js';

export const KNOWLEDGE_TOKENIZER_VERSION = 'zh-CN-word-unicode61-v1';
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
export function tokenize(text: string): readonly string[] {
  return Array.from(segmenter.segment(text)).filter(part => part.isWordLike).map(part => part.segment);
}
export interface SearchBudget {
  readonly limit?: number;
  readonly literalScanLimit?: number;
}
export interface KnowledgeSearchHit {
  readonly document: OkfDocument;
  readonly match: 'literal' | 'fts';
  readonly freshness: FreshnessReport;
}
export interface KnowledgeSearchResult {
  readonly hits: readonly KnowledgeSearchHit[];
  readonly literalScanTruncated: boolean;
}
interface SearchRow {
  id: number; pack_id: string; concept_id: string; rel_path: string; source: string; rank: number;
}
function bounded(value: number | undefined, fallback: number, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) throw new RangeError(`Search budget must be 1..${maximum}`);
  return result;
}
function ftsRows(db: Database.Database, query: string, limit: number): SearchRow[] {
  const words = tokenize(query);
  if (words.length > 32) throw new RangeError('Search query exceeds 32 words');
  if (!words.length) return [];
  const expression = words.map(word => `"${word.replaceAll('"', '""')}"`).join(' AND ');
  return db.prepare(`SELECT n.*, nodes_fts.rank FROM nodes_fts JOIN nodes n ON n.id = nodes_fts.rowid
    WHERE nodes_fts MATCH ? ORDER BY nodes_fts.rank, n.pack_id COLLATE BINARY, n.concept_id COLLATE BINARY LIMIT ?`)
    .all(expression, limit) as SearchRow[];
}
function order(a: SearchRow, b: SearchRow): number {
  return a.pack_id < b.pack_id ? -1 : a.pack_id > b.pack_id ? 1
    : a.concept_id < b.concept_id ? -1 : a.concept_id > b.concept_id ? 1 : 0;
}
function literal(row: SearchRow, query: string): boolean {
  return `${row.concept_id}\n${row.source}`.toLowerCase().includes(query.toLowerCase());
}
function mergeHits(fts: SearchRow[], scanned: SearchRow[], options: { query: string; limit: number }): readonly Omit<KnowledgeSearchHit, 'freshness'>[] {
  const { query, limit } = options;
  const candidates = new Map<number, SearchRow>();
  for (const row of fts) candidates.set(row.id, row);
  for (const row of scanned) {
    if (literal(row, query) && !candidates.has(row.id)) candidates.set(row.id, { ...row, rank: 0 });
  }
  // Code punctuation and path separators are significant; FTS word matches alone are insufficient.
  const exactRequired = /[^\p{L}\p{N}\s]/u.test(query);
  return Object.freeze([...candidates.values()].filter(row => !exactRequired || literal(row, query))
    .sort((a, b) => Number(literal(b, query)) - Number(literal(a, query)) || a.rank - b.rank || order(a, b))
    .slice(0, limit).map(row => Object.freeze({
      document: parseOkfDocument({ packId: row.pack_id, relPath: row.rel_path, source: row.source }),
      match: literal(row, query) ? 'literal' as const : 'fts' as const,
    })));
}
export function searchKnowledge(db: Database.Database, text: string, budget: SearchBudget = {}): KnowledgeSearchResult {
  const limit = bounded(budget.limit, 20, 100);
  const scanLimit = bounded(budget.literalScanLimit, 1000, 10_000);
  if (text.length > 512 || text.includes('\0')) throw new RangeError('Search query exceeds 512 UTF-16 units or contains NUL');
  const query = text.trim();
  if (!query) return Object.freeze({ hits: Object.freeze([]), literalScanTruncated: false });
  const fts = ftsRows(db, query, limit);
  const scanned = db.prepare('SELECT * FROM nodes ORDER BY pack_id COLLATE BINARY, concept_id COLLATE BINARY LIMIT ?')
    .all(scanLimit + 1) as SearchRow[];
  const hits = mergeHits(fts, scanned.slice(0, scanLimit), { query, limit }).map(hit => Object.freeze({ ...hit,
    document: withIndexedTrust(db, hit.document),
    freshness: readFreshness(db, hit.document.key!)! }));
  return Object.freeze({ hits: Object.freeze(hits),
    literalScanTruncated: scanned.length > scanLimit });
}
