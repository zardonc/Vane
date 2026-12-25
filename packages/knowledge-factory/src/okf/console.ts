import { resolveOkfReference, type OkfReference } from './paths.js';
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
}
export interface OkfConsole {
  readonly entryNode: boolean;
  readonly bodyBytes: number;
  readonly defaultInlineEligible: boolean;
  /** Retained producer layer value; no additional required schema. */
  readonly layer: unknown;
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
function anchors(value: unknown, warnings: OkfWarning[]): OkfAnchor[] {
  return list(value, 'anchors', warnings).flatMap(entry => {
    const { path, lines, sha256 } = record(entry);
    const validLines = Array.isArray(lines) && lines.length === 2
      && lines.every(line => Number.isSafeInteger(line) && line >= 1) && lines[0] <= lines[1];
    if (typeof path !== 'string' || !path || !validLines || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) {
      warnings.push({ code: 'invalid-anchor', message: 'Expected anchor {path, lines: [start, end], sha256}, 1-based inclusive' });
      return [];
    }
    return [{ path, lines: [lines[0] as number, lines[1] as number] as const, sha256 }];
  });
}
export function parseConsole(input: {
  value: unknown; documentPath: string; body: string; current: boolean; warnings: OkfWarning[];
}): OkfConsole {
  const fields = record(input.value);
  const { warnings } = input;
  if (!isAbsent(input.value) && fields !== input.value) warnings.push({ code: 'invalid-console', message: 'x_console must be a mapping' });
  if (!isAbsent(fields.entry_node) && typeof fields.entry_node !== 'boolean') warnings.push({ code: 'invalid-entry-node', message: 'entry_node must be boolean' });
  const entryNode = fields.entry_node === true;
  const bodyBytes = Buffer.byteLength(input.body, 'utf8');
  if (entryNode && bodyBytes > 4096) warnings.push({ code: 'entry-node-budget-exceeded', message: 'Entry body exceeds 4096 UTF-8 bytes; default inline injection disabled' });
  return { entryNode, bodyBytes, defaultInlineEligible: entryNode && bodyBytes <= 4096 && input.current,
    layer: fields.layer ?? null, relations: relations(fields.relations, { path: input.documentPath, warnings }),
    anchors: anchors(fields.anchors, warnings) };
}
