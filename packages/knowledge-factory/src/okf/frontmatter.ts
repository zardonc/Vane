import { isMap, parseDocument } from 'yaml';
import { yamlNumber } from './values.js';

export function parseFrontmatter(source: string): {
  rawFrontmatter: string; frontmatter: Record<string, unknown>; body: string;
} {
  if (!source.startsWith('---')) return { rawFrontmatter: '', frontmatter: {}, body: source };
  const match = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(source);
  if (!match || match.index !== 0) throw new Error('Expected exact YAML frontmatter delimiters');
  const rawFrontmatter = match[1]!;
  const yaml = parseDocument(rawFrontmatter, { version: '1.2', schema: 'core', uniqueKeys: true,
    intAsBigInt: true, resolveKnownTags: false });
  if (yaml.errors.length || yaml.warnings.length || !isMap(yaml.contents)) {
    throw new Error('Expected a valid YAML 1.2 core mapping without unsupported tags');
  }
  return { rawFrontmatter, frontmatter: yaml.toJS({ reviver: yamlNumber }) as Record<string, unknown>,
    body: source.slice(match[0].length) };
}
export function decodeSource(source: string | Uint8Array): string {
  if (typeof source !== 'string') return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source);
  if (Buffer.from(source, 'utf8').toString('utf8') !== source) throw new Error('Source must be valid UTF-8');
  return source;
}
