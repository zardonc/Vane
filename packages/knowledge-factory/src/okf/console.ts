import { resolveOkfReference, type OkfReference } from './paths.js';
import { isDeepStrictEqual } from 'node:util';
import { isAbsent } from './values.js';
import type { OkfWarning } from './index.js';

export interface OkfRelation {
  readonly type: 'depends_on' | 'derived_from';
  readonly target: OkfReference;
}
export interface OkfAnchor {
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly sha256: string;
  readonly exactLfSha256?: string;
  readonly trimmedSha256?: string;
  readonly headLine?: string;
  readonly tailLine?: string;
}
export interface OkfConsole {
  readonly conflicted: boolean;
  readonly entryNode: boolean;
  readonly bodyBytes: number;
  readonly defaultInlineEligible: boolean;
  /** Retained producer layer value; no additional required schema. */
  readonly layer: unknown;
  readonly appliesTo: readonly string[];
  readonly overrides: string | null;
  readonly relations: readonly OkfRelation[];
  readonly anchors: readonly OkfAnchor[];
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function list(value: unknown, field: string, warnings: OkfWarning[]): readonly unknown[] {
  if (isAbsent(value)) return [];
  if (Array.isArray(value)) return value;
  warnings.push({ code: `invalid-${field}`, message: `${field} must be a list` });
  return [];
}
function relations(value: unknown, context: { path: string; warnings: OkfWarning[] }): OkfRelation[] {
  return list(value, 'relations', context.warnings).flatMap(entry => {
    const { type, target } = record(entry);
    if ((type !== 'depends_on' && type !== 'derived_from') || typeof target !== 'string' || !target) {
      context.warnings.push({ code: 'invalid-relation', message: 'Expected relation {type, target}' });
      return [];
    }
    const resolved = resolveOkfReference(context.path, target);
    if (resolved.kind === 'invalid') context.warnings.push({ code: 'invalid-relation-target', message: 'Relation target is not a URI reference' });
    return [{ type, target: resolved }];
  });
}
function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}
function anchors(value: unknown, warnings: OkfWarning[]): OkfAnchor[] {
  return list(value, 'anchors', warnings).flatMap(entry => {
    const { path, lines, sha256, exactLfSha256, trimmedSha256, headLine, tailLine } = record(entry);
    const hash = exactLfSha256 ?? sha256;
    const validLines = Array.isArray(lines) && lines.length === 2
      && lines.every(line => Number.isSafeInteger(line) && line >= 1) && lines[0] <= lines[1];
    if (typeof path !== 'string' || !path || !validLines || !isHash(hash)
      || (sha256 != null && !isHash(sha256)) || (trimmedSha256 != null && !isHash(trimmedSha256))
      || (headLine != null && typeof headLine !== 'string') || (tailLine != null && typeof tailLine !== 'string')) {
      warnings.push({ code: 'invalid-anchor', message: 'Expected anchor path, inclusive 1-based lines and a valid exact LF SHA-256 baseline' });
      return [];
    }
    if (typeof exactLfSha256 === 'string' && typeof sha256 === 'string' && exactLfSha256.toLowerCase() !== sha256.toLowerCase()) {
      warnings.push({ code: 'anchor-hash-conflict', message: 'Exact LF and legacy SHA-256 baselines disagree' });
      return [];
    }
    return [{ path, lines: [lines[0] as number, lines[1] as number] as const, sha256: hash,
      ...(typeof exactLfSha256 === 'string' ? { exactLfSha256 } : {}),
      ...(typeof trimmedSha256 === 'string' ? { trimmedSha256 } : {}),
      ...(typeof headLine === 'string' ? { headLine } : {}), ...(typeof tailLine === 'string' ? { tailLine } : {}) }];
  });
}
function appliesTo(value: unknown, warnings: OkfWarning[]): readonly string[] {
  if (typeof value === 'string' && value.trim()) return [value];
  return list(value, 'applies-to', warnings).flatMap(scope => {
    if (typeof scope === 'string' && scope.trim()) return [scope];
    warnings.push({ code: 'invalid-applies-to', message: 'applies_to entries must be nonempty strings' });
    return [];
  });
}
function comparableField(key: string, value: unknown): unknown {
  if (key !== 'anchors' || !Array.isArray(value)) return value;
  return value.map(entry => {
    const fields = record(entry);
    const hash = fields.exactLfSha256 ?? fields.sha256;
    if (!isHash(hash) || (fields.sha256 != null && (!isHash(fields.sha256)
      || fields.sha256.toLowerCase() !== hash.toLowerCase()))) return entry;
    const result: Record<string, unknown> = { ...fields, sha256: hash.toLowerCase() };
    delete result.exactLfSha256;
    if (isHash(result.trimmedSha256)) result.trimmedSha256 = result.trimmedSha256.toLowerCase();
    return result;
  });
}
export function parseConsole(input: {
  value: unknown; legacyValue?: unknown; documentPath: string; body: string; current: boolean; warnings: OkfWarning[];
}): OkfConsole {
  const current = record(input.value);
  const legacy = record(input.legacyValue);
  const { warnings } = input;
  const invalidCurrent = input.value != null && current !== input.value;
  const invalidLegacy = input.legacyValue != null && legacy !== input.legacyValue;
  if (invalidCurrent) warnings.push({ code: 'invalid-vane', message: 'x_vane must be a mapping' });
  if (invalidLegacy) warnings.push({ code: 'invalid-console', message: 'x_console must be a mapping' });
  const fields = { ...legacy, ...current };
  const conflicts = Object.keys(current).filter(key => Object.hasOwn(legacy, key) && !isDeepStrictEqual(comparableField(key, current[key]), comparableField(key, legacy[key])));
  for (const key of conflicts) delete fields[key];
  if (conflicts.length) warnings.push({ code: 'extension-conflict', message: `x_vane and x_console disagree on: ${conflicts.join(', ')}` });
  const conflicted = invalidCurrent || invalidLegacy || conflicts.length > 0;
  if (!isAbsent(fields.entry_node) && typeof fields.entry_node !== 'boolean') warnings.push({ code: 'invalid-entry-node', message: 'entry_node must be boolean' });
  const entryNode = fields.entry_node === true;
  const bodyBytes = Buffer.byteLength(input.body, 'utf8');
  if (entryNode && bodyBytes > 4096) warnings.push({ code: 'entry-node-budget-exceeded', message: 'Entry body exceeds 4096 UTF-8 bytes; default inline injection disabled' });
  const parsedAnchors = anchors(fields.anchors, warnings);
  const anchorConflict = warnings.some(warning => warning.code === 'anchor-hash-conflict');
  const overrides = typeof fields.overrides === 'string' && fields.overrides.trim() ? fields.overrides : null;
  if (!isAbsent(fields.overrides) && !overrides) warnings.push({ code: 'invalid-overrides', message: 'overrides must be a nonempty shared concept reference' });
  return { conflicted: conflicted || anchorConflict, entryNode, bodyBytes,
    defaultInlineEligible: entryNode && bodyBytes <= 4096 && input.current && !conflicted && !anchorConflict,
    layer: fields.layer ?? null, relations: relations(fields.relations, { path: input.documentPath, warnings }),
    appliesTo: appliesTo(fields.applies_to, warnings), overrides, anchors: parsedAnchors };
}
