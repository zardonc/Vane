import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { decodeSource } from '../okf/frontmatter.js';
import type { OkfDocumentInput } from '../okf/index.js';
import { normalizeDocumentPath } from '../okf/paths.js';
import { freezeValue } from '../okf/values.js';
import { isEvidenceHash, sameContext, type KnowledgeEvidencePort, type KnowledgeMountConfirmation,
  contentEvidence, type KnowledgeMountFile, type KnowledgeMountSnapshot } from '../freshness/evidence.js';
import type { AnchorSourcePort } from '../freshness/anchors.js';

export interface KnowledgeMountPreview {
  readonly snapshot: KnowledgeMountSnapshot;
  readonly approvedSha256: string | null;
  readonly requiresConfirmation: boolean;
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly dependencyNotices: readonly string[];
}
export interface MountEvidence {
  readonly state: 'confirmed' | 'unknown' | 'changed';
  readonly snapshotSha256: string;
  readonly notices: readonly string[];
  readonly confirmation?: KnowledgeMountConfirmation;
}
function snapshot(packId: string, supplied: readonly KnowledgeMountFile[]): KnowledgeMountSnapshot {
  if (!packId || !Array.isArray(supplied)) throw new Error('A mounted pack needs an explicit identity and file manifest');
  const keys = new Set<string>();
  const files = supplied.map(file => {
    if (normalizeDocumentPath(file.relPath) !== file.relPath || !isEvidenceHash(file.sha256)) throw new Error('Invalid mount file baseline');
    const key = file.relPath.normalize('NFC');
    if (keys.has(key)) throw new Error('Duplicate logical mount file identity');
    keys.add(key);
    return { relPath: file.relPath, sha256: file.sha256.toLowerCase() };
  }).sort((a, b) => a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0);
  const sha256 = createHash('sha256').update(JSON.stringify([packId, files])).digest('hex');
  return freezeValue({ packId, sha256, files });
}
function confirmation(packId: string, port: KnowledgeEvidencePort | undefined,
  records: readonly KnowledgeMountConfirmation[]): KnowledgeMountConfirmation | undefined {
  if (!port) return undefined;
  const matches = records.filter(record => record?.snapshot?.packId === packId && sameContext(record.context, port.context));
  if (matches.length !== 1) return undefined;
  const record = matches[0]!;
  if (typeof record.approvalRef !== 'string' || !record.approvalRef.trim() || !Array.isArray(record.dependencies)) return undefined;
  try {
    return snapshot(packId, record.snapshot.files).sha256 === record.snapshot.sha256.toLowerCase() ? record : undefined;
  } catch { return undefined; }
}
/** Reads the current physical sources for preview; it does not refresh or approve the cache. */
export function previewMount(inputs: readonly OkfDocumentInput[], packId: string, port?: KnowledgeEvidencePort,
  sources?: AnchorSourcePort): KnowledgeMountPreview {
  const current = snapshot(packId, inputs.filter(input => input.packId === packId).map(input => ({
    relPath: normalizeDocumentPath(input.relPath), sha256: createHash('sha256').update(decodeSource(input.source), 'utf8').digest('hex'),
  })));
  const approved = confirmation(packId, port, port?.read().mounts ?? []);
  const dependencies = mountDependencies(approved, port, sources);
  const prior = new Map(approved?.snapshot.files.map(file => [file.relPath, file.sha256.toLowerCase()]));
  const paths = new Set(current.files.map(file => file.relPath));
  return freezeValue({ snapshot: current, approvedSha256: approved?.snapshot.sha256 ?? null,
    requiresConfirmation: approved?.snapshot.sha256.toLowerCase() !== current.sha256 || dependencies?.state !== 'fresh',
    dependencyNotices: dependencies?.notices ?? [],
    added: current.files.filter(file => !prior.has(file.relPath)).map(file => file.relPath),
    changed: current.files.filter(file => prior.has(file.relPath) && prior.get(file.relPath) !== file.sha256).map(file => file.relPath),
    removed: [...prior.keys()].filter(path => !paths.has(path)).sort() });
}
function mountDependencies(approved: KnowledgeMountConfirmation | undefined, port: KnowledgeEvidencePort | undefined,
  sources: AnchorSourcePort | undefined, sourceHashes = new Map<string, string | null>()) {
  return approved ? contentEvidence({ key: [approved.snapshot.packId, '@mount'], sha256: approved.snapshot.sha256.toLowerCase(),
    pitfall: false, port, confirmations: [], sources, sourceHashes,
    fallback: { key: [approved.snapshot.packId, '@mount'], sha256: approved.snapshot.sha256, context: approved.context,
      approvalRef: approved.approvalRef, dependencies: approved.dependencies } }) : null;
}
export function readMountEvidence(db: Database.Database, packs: readonly string[], port: KnowledgeEvidencePort | undefined,
  records: readonly KnowledgeMountConfirmation[], sources?: AnchorSourcePort,
  sourceHashes = new Map<string, string | null>()): ReadonlyMap<string, MountEvidence> {
  const result = new Map<string, MountEvidence>();
  for (const packId of packs) {
    const files = db.prepare('SELECT rel_path AS relPath, sha256 FROM file_hashes WHERE pack_id=?').all(packId) as KnowledgeMountFile[];
    const current = snapshot(packId, files);
    const approved = confirmation(packId, port, records);
    const dependencies = mountDependencies(approved, port, sources, sourceHashes);
    const state = !approved || dependencies?.state === 'unknown' ? 'unknown'
      : approved.snapshot.sha256.toLowerCase() !== current.sha256 || dependencies?.state === 'stale' ? 'changed' : 'confirmed';
    result.set(packId, { state, snapshotSha256: current.sha256, ...(state === 'confirmed' && approved ? { confirmation: approved } : {}),
      notices: [...dependencies?.notices ?? [], ...(state === 'confirmed' ? [] : [state === 'changed' ? 'Mounted knowledge snapshot or dependencies changed; preview and confirmation required'
        : 'No confirmed mount snapshot for the current workspace/source/environment'])] });
  }
  return result;
}
