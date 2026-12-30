import { posix } from 'node:path';

export type OkfReference =
  | { readonly kind: 'concept'; readonly reference: string; readonly conceptId: string }
  | { readonly kind: 'asset'; readonly reference: string; readonly path: string }
  | { readonly kind: 'external' | 'invalid'; readonly reference: string };
/** Resolve URI references only; never perform host filesystem lookup. */
export function resolveOkfReference(documentPath: string, reference: string): OkfReference {
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith('//')) {
    return Object.freeze({ kind: 'external', reference });
  }
  if (/[\\\s]/u.test(reference) || /%(?![0-9a-f]{2})/i.test(reference)) {
    return Object.freeze({ kind: 'invalid', reference });
  }
  const uriPath = reference.split(/[?#]/, 1)[0]!;
  const resolved = posix.normalize(uriPath.startsWith('/') ? uriPath.slice(1)
    : uriPath ? posix.join(posix.dirname(documentPath), uriPath) : documentPath);
  if (resolved === '..' || resolved.startsWith('../')) return Object.freeze({ kind: 'external', reference });
  let path: string;
  try { path = resolved.split('/').map(segment => decodeURIComponent(segment).replaceAll('/', '%2F').replaceAll('\\', '%5C')).join('/'); }
  catch { return Object.freeze({ kind: 'invalid', reference }); }
  path = posix.normalize(path);
  if (path === '..' || path.startsWith('../')) return Object.freeze({ kind: 'external', reference });
  if (path.includes('\0')) return Object.freeze({ kind: 'invalid', reference });
  if (path.endsWith('.md') && !['index.md', 'log.md'].includes(posix.basename(path)) && !path.split('/').some(segment => segment.startsWith('.'))) {
    return Object.freeze({ kind: 'concept', reference, conceptId: path.slice(0, -3) });
  }
  return Object.freeze({ kind: 'asset', reference, path });
}

export function normalizeDocumentPath(path: string): string {
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.includes('\\') || path.includes('\0')) {
    throw new Error('Document path must be bundle-relative with POSIX separators');
  }
  const normalized = posix.normalize(path);
  if (normalized === '..' || normalized.startsWith('../') || normalized === '.') throw new Error('Document path is outside the bundle');
  return normalized;
}
export function isConceptPath(path: string): boolean {
  return path.endsWith('.md') && !['index.md', 'log.md'].includes(posix.basename(path))
    && !path.split('/').some(segment => segment.startsWith('.'));
}

/** Logical lookup only; never rewrite protocol IDs or filesystem paths. */
export function normalizeConceptId(id: string): string { return id.normalize('NFC'); }
