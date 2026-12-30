import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, readdirSync, lstatSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { OkfAnchor } from '../okf/console.js';
import type { KnowledgePackDirectory } from '../store/sources.js';
import { decodeSource } from '../okf/frontmatter.js';

export type FreshnessState = 'fresh' | 'stale' | 'updating' | 'unknown';
export interface AnchorSourcePort {
  readonly roots: readonly string[];
  /** A pack-root-relative, case-sensitive reference. Null means missing source. */
  readonly read: (packId: string, path: string) => string | null;
}
/** Physical containment and exact case checks, also on Windows. Never follows an escaping symlink. */
export function boundedFile(root: string, path: string, writable = false): string {
  if (!path || path.includes('\\') || path.includes('\0') || isAbsolute(path)
    || /^[a-z]:/i.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
    throw new Error('Path must be bounded, pack-root-relative and use POSIX separators');
  }
  if (path.includes(':') || path.split('/').some(p => /[. ]$/.test(p)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) {
    throw new Error('Path cannot use streams, reserved device names or trailing dot/space aliases');
  }
  const physicalRoot = realpathSync(root);
  let current = physicalRoot;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    if (!readdirSync(current).includes(part)) {
      if (writable && index === parts.length - 1) {
        if (process.platform === 'win32' && readdirSync(current).some(name => name.toLowerCase() === part.toLowerCase())) throw new Error('Case-colliding write path');
        return join(current, part);
      }
      const error = new Error(`Missing case-sensitive source: ${path}`) as NodeJS.ErrnoException;
      error.code = 'ENOENT'; throw error;
    }
    current = join(current, part);
    if (writable) {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error('Writer refuses symbolic links');
      if (stat.isFile() && stat.nlink > 1) throw new Error('Writer refuses hard-linked file aliases');
    }
    const physical = realpathSync(current);
    const inside = relative(physicalRoot, physical);
    if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) throw new Error('Source path escapes mounted root');
  }
  return resolve(current);
}
export function directoryAnchorSource(packs: readonly KnowledgePackDirectory[]): AnchorSourcePort {
  const mounted = new Map(packs.map(pack => [pack.packId, realpathSync(pack.directory)]));
  if (mounted.size !== packs.length) throw new Error('Duplicate anchor pack identity');
  return Object.freeze({ roots: Object.freeze([...mounted.values()]), read: (packId: string, path: string) => {
    const root = mounted.get(packId);
    if (!root) return null;
    try { return decodeSource(readFileSync(boundedFile(root, path))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  } });
}
export interface AnchorValidation {
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly state: 'fresh' | 'stale' | 'unknown';
  readonly relocated: boolean;
  readonly candidates: number;
  readonly notice?: string;
}
/** Inclusive 1-based lines; CRLF/LF normalize to LF, with no extra final newline. */
export function hashAnchorLines(source: string, lines: readonly [number, number]): string {
  const [start, end] = lines;
  const all = decodeSource(source).replaceAll('\r\n', '\n').split('\n');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > all.length) {
    throw new RangeError('Anchor lines must be inclusive 1-based lines within source');
  }
  return createHash('sha256').update(all.slice(start - 1, end).join('\n'), 'utf8').digest('hex');
}
export function validateAnchor(anchor: OkfAnchor, source: string | null, cachedLines = anchor.lines): AnchorValidation {
  const result = { path: anchor.path, lines: cachedLines, relocated: cachedLines[0] !== anchor.lines[0], candidates: 0 };
  if (source === null) return Object.freeze({ ...result, state: 'unknown', notice: 'Source is missing or not mounted' });
  const all = decodeSource(source).replaceAll('\r\n', '\n').split('\n');
  const width = anchor.lines[1] - anchor.lines[0] + 1;
  const matches: number[] = [];
  let hintCandidates = 0;
  const hasHints = anchor.headLine !== undefined || anchor.tailLine !== undefined;
  for (let offset = 0; offset + width <= all.length; offset++) {
    if (hasHints && (anchor.headLine === undefined || all[offset] === anchor.headLine)
      && (anchor.tailLine === undefined || all[offset + width - 1] === anchor.tailLine)) hintCandidates++;
    const hash = createHash('sha256').update(all.slice(offset, offset + width).join('\n'), 'utf8').digest('hex');
    if (hash === anchor.sha256.toLowerCase()) matches.push(offset + 1);
  }
  if (hintCandidates > 1) return Object.freeze({ ...result, state: 'unknown', candidates: hintCandidates,
    notice: 'Ambiguous head/tail anchor relocation; no source position selected' });
  if (!matches.length) {
    if (anchor.trimmedSha256) {
      for (let offset = 0; offset + width <= all.length; offset++) {
        const hash = createHash('sha256').update(all.slice(offset, offset + width).map(line => line.trim()).join('\n'), 'utf8').digest('hex');
        if (hash === anchor.trimmedSha256.toLowerCase()) return Object.freeze({ ...result, state: 'stale',
          notice: 'format_or_indent_changed: only trimmed content matches; recheck the exact baseline' });
      }
    }
    return Object.freeze({ ...result, state: 'stale', notice: 'Anchored content changed or cannot be located' });
  }
  if (matches.length > 1) return Object.freeze({ ...result, state: 'unknown', candidates: matches.length,
    notice: 'Ambiguous exact anchor relocation; no source position selected' });
  const start = matches[0]!;
  return Object.freeze({ path: anchor.path, lines: Object.freeze([start, start + width - 1] as const), state: 'fresh',
    relocated: start !== anchor.lines[0], candidates: matches.length,
 });
}
