import { createHash } from 'node:crypto';
import { decodeSource, parseFrontmatter } from './frontmatter.js';
import { normalizeDocumentPath, isConceptPath, resolveOkfReference, type OkfReference } from './paths.js';
import { parseConsole, type OkfConsole } from './console.js';
import { freezeValue, isAbsent } from './values.js';
import { parseTrust, type OkfTrust } from './trust.js';
export type { OkfTrust, OkfVerification } from './trust.js';

export interface OkfDocumentInput {
  readonly packId: string;
  readonly relPath: string;
  readonly source: string | Uint8Array;
}
export interface OkfWarning {
  readonly code: string;
  readonly message: string;
}
export interface OkfDocument {
  readonly source: string;
  readonly rawFrontmatter: string;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly sha256: string;
  readonly relPath: string;
  readonly conceptId: string | null;
  readonly key: readonly [string, string] | null;
  readonly type: string | null;
  readonly status: string;
  readonly trust: OkfTrust;
  readonly warnings: readonly OkfWarning[];
  readonly supersededBy: OkfReference | null;
  readonly console: OkfConsole;
}
export function parseOkfDocument(input: OkfDocumentInput): OkfDocument {
  const source = decodeSource(input.source);
  const { rawFrontmatter, frontmatter, body } = parseFrontmatter(source);
  const type = typeof frontmatter.type === 'string' && frontmatter.type.trim() ? frontmatter.type : null;
  const relPath = normalizeDocumentPath(input.relPath);
  const conceptId = type && isConceptPath(relPath) ? relPath.slice(0, -3) : null;
  const status = isAbsent(frontmatter.status) ? 'stable' : typeof frontmatter.status === 'string' ? frontmatter.status : 'unknown';
  const warnings: OkfWarning[] = [];
  if (!['stable', 'draft', 'deprecated'].includes(status)) warnings.push({ code: 'unknown-status', message: 'Unknown status is excluded from current knowledge' });
  const supersededBy = typeof frontmatter.superseded_by === 'string' && frontmatter.superseded_by
    ? resolveOkfReference(relPath, frontmatter.superseded_by) : null;
  if (supersededBy && status !== 'deprecated') warnings.push({ code: 'superseded-non-deprecated', message: 'superseded_by on a non-deprecated concept' });
  const console = parseConsole({ value: frontmatter.x_vane, legacyValue: frontmatter.x_console, documentPath: relPath, body, current: conceptId !== null && (status === 'stable' || status === 'draft'), warnings });
  const trust = parseTrust(frontmatter, warnings);
  return freezeValue({ source, rawFrontmatter, frontmatter: Object.freeze(frontmatter),
    body, sha256: createHash('sha256').update(source).digest('hex'),
    relPath, conceptId, key: conceptId ? Object.freeze([input.packId, conceptId.normalize('NFC')] as const) : null,
    type, status, trust, supersededBy, console, warnings });
}
