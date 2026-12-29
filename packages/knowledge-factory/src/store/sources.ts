import * as fs from 'node:fs';
import { constants, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { KnowledgeSourcePort } from './index.js';

export interface KnowledgePackDirectory {
  readonly packId: string;
  readonly directory: string;
}
interface SourceFile { readonly packId: string; readonly relPath: string; readonly path: string }
function readDirectory(pack: KnowledgePackDirectory, directory: string, files: SourceFile[], prefix = ''): void {
  const root = lstatSync(directory);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new Error('Knowledge directory is an unknown link or is no longer a directory');
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      // Dirent cannot prevent a replacement between enumeration and inspection.
      // Platforms without no-follow open support retain the current path check.
      const current = constants.O_NOFOLLOW === undefined && !(entry.isFile() && entry.name.endsWith('.md')) ? lstatSync(path) : entry;
      if (current.isSymbolicLink()) throw new Error(`Knowledge importer refuses unknown links: ${path}`);
      const relPath = `${prefix}${entry.name}`.split('\\').join('/');
      if (current.isDirectory()) { readDirectory(pack, path, files, `${relPath}/`); continue; }
      if (!current.isFile() || !entry.name.endsWith('.md')) continue;
      files.push({ packId: pack.packId, relPath, path });
  }
}
// Self-contained so the same checked reader runs in the caller and workers.
function readMarkdownFile(file: SourceFile, io: typeof fs): { packId: string; relPath: string; source: string } {
  const before = io.constants.O_NOFOLLOW === undefined ? io.lstatSync(file.path) : undefined;
  if (before?.isSymbolicLink()) throw new Error(`Knowledge importer refuses unknown links: ${file.path}`);
  const descriptor = io.openSync(file.path, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW ?? 0) | (io.constants.O_NONBLOCK ?? 0));
  try {
    const current = io.fstatSync(descriptor);
    if (!current.isFile()) throw new Error(`Knowledge importer requires a regular file: ${file.path}`);
    if (current.nlink > 1) throw new Error(`Knowledge importer refuses hard-linked aliases: ${file.path}`);
    if (before && (before.dev !== current.dev || before.ino !== current.ino)) throw new Error(`Knowledge source changed during open: ${file.path}`);
    let source = io.readFileSync(descriptor, 'utf8');
    if (source.includes('\uFFFD')) {
      const chunks: Buffer[] = [];
      let position = 0;
      for (;;) {
        const chunk = Buffer.allocUnsafe(64 * 1024);
        const length = io.readSync(descriptor, chunk, 0, chunk.length, position);
        if (!length) break;
        chunks.push(chunk.subarray(0, length)); position += length;
      }
      source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    }
    return { packId: file.packId, relPath: file.relPath, source };
  } finally { io.closeSync(descriptor); }
}
function sourceReaders() {
  const readers = Array.from({ length: 2 }, () => {
    const channel = new MessageChannel();
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      const fs = require('node:fs');
      const read = (${readMarkdownFile.toString()});
      workerData.on('message', ({ files, signal }) => {
        try { workerData.postMessage({ files: files.map(file => read(file, fs)) }); }
        catch (error) { workerData.postMessage({ error: String(error) }); }
        finally { Atomics.store(signal, 0, 1); Atomics.notify(signal, 0); }
      });
    `, { eval: true, workerData: channel.port2, transferList: [channel.port2] });
    worker.on('error', () => { /* The synchronous wait reports a bounded failure. */ });
    worker.unref(); channel.port1.unref();
    return { worker, port: channel.port1 };
  });
  return {
    read(files: SourceFile[]) {
      const middle = Math.ceil(files.length / 2);
      const jobs=readers.map(reader=>({...reader,signal:new Int32Array(new SharedArrayBuffer(4))}));
      jobs.forEach((reader, index) => {
        reader.port.postMessage({ files: files.slice(index * middle, (index + 1) * middle), signal: reader.signal });
      });
      return jobs.flatMap(reader => {
        if (Atomics.wait(reader.signal, 0, 0, 30_000) === 'timed-out') throw new Error('Knowledge source reader timed out');
        const result = receiveMessageOnPort(reader.port)?.message as { files?: ReturnType<typeof readMarkdownFile>[]; error?: string } | undefined;
        if (!result || result.error || !result.files) throw new Error(result?.error ?? 'Knowledge source reader failed');
        return result.files;
      });
    },
    close() { for (const reader of readers) { reader.port.close(); void reader.worker.terminate(); } },
  };
}
/** Read-only mounted-pack snapshot. Unknown links reject the snapshot; dot paths are excluded. */
export function directoryKnowledgeSource(packs: readonly KnowledgePackDirectory[]): KnowledgeSourcePort {
  const identities = new Set<string>();
  for (const pack of packs) {
    if (identities.has(pack.packId)) throw new Error(`Duplicate knowledge pack identity: ${pack.packId}`);
    identities.add(pack.packId);
    const root = lstatSync(pack.directory);
    if (root.isSymbolicLink() || !root.isDirectory()) throw new Error('Knowledge mount refuses unknown directory links');
  }
  const mounted = packs.map(pack => Object.freeze({ packId: pack.packId, directory: realpathSync(pack.directory) }));
  let readers: ReturnType<typeof sourceReaders> | undefined;
  return Object.freeze({ roots: Object.freeze(mounted.map(pack => pack.directory)),
    close: () => { readers?.close(); readers = undefined; },
    read: () => {
      const files: SourceFile[] = [];
      // Inspect every directory entry on each snapshot; no mtime or size cache
      // is consulted. Check Markdown metadata on the descriptor we actually read.
      for (const pack of mounted) readDirectory(pack, pack.directory, files);
      try {
        if (files.length < 1000) return files.map(file => readMarkdownFile(file, fs));
        readers ??= sourceReaders();
        return readers.read(files);
      } catch (error) { readers?.close(); readers = undefined; throw error; }
    } });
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
