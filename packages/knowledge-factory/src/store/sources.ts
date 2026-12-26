import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { OkfDocumentInput } from '../okf/index.js';
import type { KnowledgeSourcePort } from './index.js';

export interface KnowledgePackDirectory {
  readonly packId: string;
  readonly directory: string;
}
function readDirectory(pack: KnowledgePackDirectory, directory: string): OkfDocumentInput[] {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .filter(entry => !entry.name.startsWith('.')).flatMap(entry => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return readDirectory(pack, path);
      if (!entry.isFile() || !entry.name.endsWith('.md')) return [];
      return [{ packId: pack.packId, relPath: relative(pack.directory, path).split('\\').join('/'), source: readFileSync(path) }];
    });
}
/** Read-only, complete mounted-pack snapshot. Symlink entries and dot directories are excluded. */
export function directoryKnowledgeSource(packs: readonly KnowledgePackDirectory[]): KnowledgeSourcePort {
  const mounted = packs.map(pack => Object.freeze({ packId: pack.packId, directory: realpathSync(pack.directory) }));
  return Object.freeze({ roots: Object.freeze(mounted.map(pack => pack.directory)),
    read: () => mounted.flatMap(pack => readDirectory(pack, pack.directory)) });
}
function physicalPath(path: string): string {
  let parent = resolve(path);
  const suffix: string[] = [];
  for (;;) {
    try { return join(realpathSync(parent), ...suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const next = dirname(parent);
      if (next === parent) throw error;
      suffix.unshift(basename(parent));
      parent = next;
    }
  }
}
export function assertExternalCache(cacheDirectory: string, roots: readonly string[]): void {
  const cache = physicalPath(cacheDirectory);
  for (const root of roots) {
    const path = relative(physicalPath(root), cache);
    if (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
      throw new Error('Knowledge cache must be outside source/project directories');
    }
  }
}
/** Internal derived files must remain physically inside the verified cache, including junction aliases. */
export function assertWithinCache(path: string, cacheDirectory: string): void {
  const child = relative(physicalPath(cacheDirectory), physicalPath(path));
  if (isAbsolute(child) || child === '..' || child.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error('Batch staging path must stay physically inside the external cache');
  }
}
