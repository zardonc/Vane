import { readFileSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs';
import type { KnowledgePackDirectory } from '../store/sources.js';
import { boundedFile } from './anchors.js';

/** Explicit write boundary, injected independently of read-only discovery/indexing. */
export interface KnowledgeWritePort {
  readonly roots: readonly string[];
  readonly pathKey: (packId: string, path: string) => string;
  readonly read: (packId: string, path: string) => Uint8Array | null;
  readonly write: (packId: string, path: string, content: Uint8Array) => void;
  readonly remove: (packId: string, path: string) => void;
}
export function directoryKnowledgeWriter(packs: readonly KnowledgePackDirectory[]): KnowledgeWritePort {
  const mounted = new Map(packs.map(pack => [pack.packId, realpathSync(pack.directory)]));
  if (mounted.size !== packs.length) throw new Error('Duplicate writer pack identity');
  const file = (packId: string, path: string) => {
    const root = mounted.get(packId); if (!root) throw new Error('Pack is not mounted for explicit writes');
    if (!path.endsWith('.md')) throw new Error('Explicit document writes require .md paths');
    return boundedFile(root, path, true);
  };
  return Object.freeze({ roots: Object.freeze([...mounted.values()]),
    pathKey: (packId: string, path: string) => {
      const key = file(packId, path); return process.platform === 'win32' ? key.toLowerCase() : key;
    },
    read: (packId: string, path: string) => {
      try { return readFileSync(file(packId, path)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    },
    write: (packId: string, path: string, content: Uint8Array) => { writeFileSync(file(packId, path), content); },
    remove: (packId: string, path: string) => { unlinkSync(file(packId, path)); },
  });
}
