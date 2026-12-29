import type Database from 'better-sqlite3';
import { withIndexedTrust } from '../store/trust.js';
import { parseOkfDocument, type OkfDocument } from '../okf/index.js';
import { readFreshness, type FreshnessReport, type FreshnessConfig } from '../freshness/index.js';

export const KNOWLEDGE_TOKENIZER_VERSION = 'zh-CN-word-unicode61-v1';
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
export function tokenize(text: string): readonly string[] {
  return Array.from(segmenter.segment(text)).filter(part => part.isWordLike).map(part => part.segment);
}
export interface SearchBudget {
  readonly limit?: number;
  readonly literalScanLimit?: number;
  /** Inspection exposes excluded knowledge with reasons; default retrieval admits current L2/confirmed L3. */
  readonly mode?: 'default' | 'inspect';
  readonly scope?: KnowledgeSearchScope;
  /** Explicit concept selection for context inspection, with the same safety checks. */
  readonly keys?: readonly (readonly [string, string])[];
}
export interface KnowledgeSearchScope {
  readonly paths?: readonly string[];
  readonly tools?: readonly string[];
  readonly error?: string;
}
export interface KnowledgeSearchHit {
  readonly document: OkfDocument;
  readonly match: 'literal' | 'fts' | 'browse';
  readonly freshness: FreshnessReport;
  readonly exclusionReasons: readonly string[];
}
export interface KnowledgeSearchResult {
  readonly hits: readonly KnowledgeSearchHit[];
  readonly literalScanTruncated: boolean;
  readonly ftsScanTruncated: boolean;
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
function mergeHits(fts: SearchRow[], scanned: SearchRow[], options: { query: string }): readonly Omit<KnowledgeSearchHit, 'freshness' | 'exclusionReasons'>[] {
  const { query } = options;
  const candidates = new Map<number, SearchRow>();
  for (const row of fts) candidates.set(row.id, row);
  for (const row of scanned) {
    if (literal(row, query) && !candidates.has(row.id)) candidates.set(row.id, { ...row, rank: 0 });
  }
  // Code punctuation and path separators are significant; FTS word matches alone are insufficient.
  const exactRequired = /[^\p{L}\p{N}\s]/u.test(query);
  return Object.freeze([...candidates.values()].filter(row => !exactRequired || literal(row, query))
    .sort((a, b) => Number(literal(b, query)) - Number(literal(a, query)) || a.rank - b.rank || order(a, b))
    .map(row => Object.freeze({
      document: parseOkfDocument({ packId: row.pack_id, relPath: row.rel_path, source: row.source }),
      match: literal(row, query) ? 'literal' as const : 'fts' as const,
    })));
}
function pitfallScopeMatches(appliesTo: readonly string[], query: string, scope?: KnowledgeSearchScope): boolean {
  return appliesTo.some(pattern => {
    if (pattern.length > 512) return false;
    const expression = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('**', '\0')
      .replaceAll('*', '[^/]*').replaceAll('?', '[^/]').replaceAll('\0', '.*');
    const pathMatch = scope?.paths?.some(path => path.length <= 512 && new RegExp(`^${expression}$`).test(path.replaceAll('\\', '/')));
    const toolMatch = scope?.tools?.includes(pattern);
    const errorMatch = !/[?*]/.test(pattern) && `${query}\n${scope?.error ?? ''}`.toLowerCase().includes(pattern.toLowerCase());
    return !!pathMatch || !!toolMatch || errorMatch;
  });
}
type Eligibility = Pick<FreshnessConfig, 'status' | 'superseded' | 'pitfall' | 'appliesTo' | 'conflicted'> & { readonly layer: unknown };
function eligibilityReasons(metadata: Eligibility, freshness: FreshnessReport, query: string, scope?: KnowledgeSearchScope): string[] {
  const reasons: string[] = [];
  if (metadata.status !== 'stable') reasons.push(`lifecycle:${metadata.status}`);
  if (metadata.superseded) reasons.push('superseded');
  if (metadata.pitfall && !pitfallScopeMatches(metadata.appliesTo, query, scope)) reasons.push('scope:pitfall-unmatched');
  if (metadata.layer === 'L3' && freshness.mount?.state !== 'confirmed') reasons.push('mount:L3-unconfirmed');
  else if (metadata.layer !== 'L2' && metadata.layer !== 'L3') reasons.push(`layer:${typeof metadata.layer === 'string' ? metadata.layer : 'unknown'}`);
  if (freshness.state !== 'fresh') reasons.push(`freshness:${freshness.state}`);
  if (metadata.conflicted) reasons.push('extension-conflict');
  return reasons;
}
function exclusionReasons(document: OkfDocument, freshness: FreshnessReport, query: string, scope?: KnowledgeSearchScope): readonly string[] {
  const reasons = eligibilityReasons({ status: document.status, layer: document.console.layer,
    superseded: document.supersededBy !== null, pitfall: document.type?.toLowerCase() === 'pitfall',
    appliesTo: document.console.appliesTo, conflicted: document.console.conflicted }, freshness, query, scope)
    .map(reason => reason === 'superseded' ? `superseded-by:${String(document.frontmatter.superseded_by)}` : reason);
  return Object.freeze(reasons);
}
function sharedOverrides(db: Database.Database, query: string, scope?: KnowledgeSearchScope): ReadonlyMap<string, string> {
  const rows = db.prepare(`SELECT n.pack_id, n.concept_id, f.config_json, f.report_json FROM nodes n
    JOIN node_freshness f ON f.node_id=n.id WHERE f.state='fresh' ORDER BY n.pack_id COLLATE BINARY, n.concept_id COLLATE BINARY`)
    .all() as { pack_id: string; concept_id: string; config_json: string; report_json: string }[];
  const documents = rows.map(row => ({ ...row, config: JSON.parse(row.config_json) as FreshnessConfig,
    report: JSON.parse(row.report_json) as FreshnessReport }));
  const shared = new Map<string, string[]>();
  for (const row of documents) {
    if (row.config.layer !== 'L3' || eligibilityReasons(row.config, row.report, query, scope).length) continue;
    const reference = `${row.pack_id}:${row.concept_id}`;
    const keys = shared.get(reference) ?? []; keys.push(JSON.stringify([row.pack_id, row.concept_id])); shared.set(reference, keys);
  }
  const result = new Map<string, string>();
  for (const row of documents) {
    if (row.config.layer !== 'L2' || !row.config.overrides || eligibilityReasons(row.config, row.report, query, scope).length) continue;
    const targets = shared.get(row.config.overrides);
    if (targets?.length === 1 && !result.has(targets[0]!)) result.set(targets[0]!, `overridden:${row.pack_id}:${row.concept_id}`);
  }
  return result;
}
function pitfallAlternatives(db:Database.Database,query:string,scope:KnowledgeSearchScope|undefined,overridden:ReadonlyMap<string,string>):ReadonlySet<string> {
  const rows=db.prepare(`SELECT n.pack_id,n.concept_id,f.config_json FROM nodes n JOIN node_freshness f ON n.id=f.node_id
    WHERE json_extract(f.config_json,'$.pitfall')=1`).all() as {pack_id:string;concept_id:string;config_json:string}[];
  const groups=new Map<string,{key:string;sha256:string}[]>();
  for(const row of rows){
    const config=JSON.parse(row.config_json) as FreshnessConfig,key=JSON.stringify([row.pack_id,row.concept_id]),report=readFreshness(db,[row.pack_id,row.concept_id]);
    if(!report||overridden.has(key)||eligibilityReasons(config,report,query,scope).length)continue;
    const domains=[`concept:${config.overrides??row.concept_id}`,
      ...config.appliesTo.filter(pattern=>pitfallScopeMatches([pattern],query,scope)).map(pattern=>`scope:${pattern}`),
      ...(scope?.paths??[]).filter(path=>pitfallScopeMatches(config.appliesTo,'',{paths:[path]})).map(path=>`path:${path}`),
      ...(scope?.tools??[]).filter(tool=>pitfallScopeMatches(config.appliesTo,'',{tools:[tool]})).map(tool=>`tool:${tool}`)];
    for(const group of domains){const items=groups.get(group)??[];items.push({key,sha256:config.sha256});groups.set(group,items);}
  }
  return new Set([...groups.values()].filter(items=>new Set(items.map(item=>item.sha256)).size>1).flatMap(items=>items.map(item=>item.key)));
}
export function searchKnowledge(db: Database.Database, text: string, budget: SearchBudget = {}, browse = false): KnowledgeSearchResult {
  if (budget.mode && budget.mode !== 'default' && budget.mode !== 'inspect') throw new Error('Unknown search mode');
  const limit = bounded(budget.limit, 20, 100);
  const scanLimit = bounded(budget.literalScanLimit, 1000, 10_000);
  if (text.length > 512 || text.includes('\0')) throw new RangeError('Search query exceeds 512 UTF-16 units or contains NUL');
  const query = text.trim();
  if (budget.keys && (!browse || !budget.keys.length || budget.keys.length > 100
    || budget.keys.some(key=>!Array.isArray(key)||key.length!==2||key.some(value=>typeof value!=='string'||!value||value.length>512))))
    throw new RangeError('Concept inspection requires 1..100 explicit keys');
  if (!query && !browse) return Object.freeze({ hits: Object.freeze([]), literalScanTruncated: false, ftsScanTruncated: false });
  const fts = query ? ftsRows(db, query, scanLimit + 1) : [];
  const where = budget.keys ? `WHERE ${budget.keys.map(()=>'(pack_id=? AND concept_id=?)').join(' OR ')}` : '';
  const scanned = db.prepare(`SELECT * FROM nodes ${where} ORDER BY pack_id COLLATE BINARY, concept_id COLLATE BINARY LIMIT ?`)
    .all(...(budget.keys?.flatMap(key=>[...key])??[]), scanLimit + 1) as SearchRow[];
  const overridden = sharedOverrides(db, query, budget.scope);
  const alternatives=pitfallAlternatives(db,query,budget.scope,overridden);
  const selected = browse ? scanned.slice(0, scanLimit).map(row => ({ document: parseOkfDocument({ packId: row.pack_id,
    relPath: row.rel_path, source: row.source }), match: 'browse' as const })) : mergeHits(fts.slice(0, scanLimit), scanned.slice(0, scanLimit), { query });
  const candidates = selected.map(hit => {
    const document = withIndexedTrust(db, hit.document);
    const freshness = readFreshness(db, document.key!)!;
    const override = overridden.get(JSON.stringify(document.key));
    return Object.freeze({ ...hit, document, freshness,
      exclusionReasons: Object.freeze([...exclusionReasons(document, freshness, query, budget.scope), ...(override ? [override] : []),
        ...(alternatives.has(JSON.stringify(document.key))?['pitfall:ambiguous_alternatives']:[])]) });
  });
  const hits = candidates.filter(hit => budget.mode === 'inspect' || !hit.exclusionReasons.length).slice(0, limit);
  return Object.freeze({ hits: Object.freeze(hits), literalScanTruncated: scanned.length > scanLimit,
    ftsScanTruncated: fts.length > scanLimit });
}
