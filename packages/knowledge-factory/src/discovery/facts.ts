import { createHash } from 'node:crypto';
import { decodeSource } from '../okf/frontmatter.js';
import type { DiscoveryEntry, ProjectDiscoveryPort } from './index.js';

export interface ProjectFactSource {
  readonly path: string;
  readonly sha256: string;
}
export interface ProjectDeclaredFact {
  readonly id: string;
  readonly kind: 'script' | 'package-manager' | 'config';
  readonly value: string;
  readonly level: 'declared';
  readonly sources: readonly ProjectFactSource[];
  readonly dependencies: readonly ProjectFactSource[];
  readonly dependencyDigest: string;
}
const configurationFiles = new Set(['tsconfig.json', 'vite.config.ts', 'vite.config.js', 'vite.config.mjs',
  'vitest.config.ts', 'vitest.config.js', 'vitest.config.mts', 'eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts']);
const dependencyFiles = new Set(['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb']);
export function isDeclarationFile(path: string): boolean {
  return configurationFiles.has(path) || dependencyFiles.has(path);
}
/** Parse explicit declarations only. Bytes are evidence, never executable input. */
export function parseDeclaredFacts(snapshots: ReadonlyMap<string, Uint8Array>): readonly ProjectDeclaredFact[] {
  const files = [...snapshots.keys()].filter(isDeclarationFile).sort();
  const dependencies = files.map(path => ({ path, sha256: createHash('sha256').update(snapshots.get(path)!).digest('hex') }));
  const dependencyDigest = createHash('sha256').update(JSON.stringify(dependencies)).digest('hex');
  const fact = (id: string, kind: ProjectDeclaredFact['kind'], value: string, file: string): ProjectDeclaredFact =>
    ({ id, kind, value, level: 'declared', sources: dependencies.filter(source => source.path === file), dependencies, dependencyDigest });
  const bytes = snapshots.get('package.json');
  const value: unknown = bytes ? JSON.parse(decodeSource(bytes)) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Package declaration must be a mapping');
  const fields = value as Record<string, unknown>;
  const scripts = fields.scripts && typeof fields.scripts === 'object' && !Array.isArray(fields.scripts)
    ? fields.scripts as Record<string, unknown> : {};
  const facts = Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim())
    .map(([name, command]) => fact(`package.json#scripts.${name}`, 'script', command, 'package.json'));
  if (typeof fields.packageManager === 'string' && fields.packageManager.trim()) facts.push(fact('package.json#packageManager', 'package-manager', fields.packageManager, 'package.json'));
  for (const file of files.filter(file => configurationFiles.has(file))) facts.push(fact(`config:${file}`, 'config', file, file));
  return facts.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
export async function readDeclaredFacts(root: string, entries: readonly DiscoveryEntry[],
  read: ProjectDiscoveryPort['read'], warnings: string[]): Promise<readonly ProjectDeclaredFact[]> {
  if (!read) return [];
  try {
    const files = entries.filter(entry => entry.kind === 'file' && isDeclarationFile(entry.name))
      .map(entry => entry.name).sort();
    const snapshots = new Map<string, Uint8Array>();
    for (const file of files) {
      const bytes = await read(root, file);
      if (bytes === null) throw new Error('Declared dependency disappeared');
      snapshots.set(file, bytes);
    }
    return parseDeclaredFacts(snapshots);
  } catch {
    warnings.push('Package declarations unavailable or invalid; no script or package-manager facts inferred');
    return [];
  }
}
