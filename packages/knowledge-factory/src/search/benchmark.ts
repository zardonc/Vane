import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directoryKnowledgeSource, directoryProjectFacts, discoverProject, nodeProjectDiscoveryPort,
  openKnowledgeIndex, type KnowledgeContentConfirmation } from '../index.js';

const temporaryPrefix = join(tmpdir(), 'vane-c6-benchmark-');
const root = mkdtempSync(temporaryPrefix);
if (!root.startsWith(temporaryPrefix)) throw new Error('Benchmark cleanup must remain inside its own temporary directory');
const project = join(root, 'project'), pack = join(project, 'knowledge'); mkdirSync(project); mkdirSync(pack);
const context = { workspaceId: 'benchmark', sourceVersion: 'fixture-v1', environmentDigest: 'fixture-env-v1' };
const cases = [
  { query: '缓存', id: 0 }, { query: '缩进', id: 1 }, { query: '隔离', id: 2 },
  { query: '挂载', id: 3 }, { query: '复检', id: 4 }, { query: '索引', id: 5 },
  { query: 'C++', id: 2500 }, { query: 'C--', id: 4999 }, { query: 'C#', id: 4998 },
  { query: 'a_b', id: 4997 }, { query: 'packages/db/entry.ts', id: 4996 }, { query: '锚', id: 4995 },
];
const terms = new Map(cases.map(value => [value.id, value.query === '锚' ? '源码锚点' : value.query]));
const confirmations: KnowledgeContentConfirmation[] = [];
const filler = `${'n'.repeat(49)} `.repeat(410);
let sourceBytes = 0;
let index: ReturnType<typeof openKnowledgeIndex> | undefined;
try {
  for (let i = 0; i < 5000; i++) {
    const id = `doc-${String(i).padStart(4, '0')}`;
    const source = `---\ntype: Rule\nx_vane: {layer: L2}\n---\n知识文档 bilingual retrieval evidence ${terms.get(i) ?? 'ordinary'}\n${filler}\n`;
    sourceBytes += Buffer.byteLength(source);
    writeFileSync(join(pack, `${id}.md`), source);
    confirmations.push({ context, approvalRef: `fixture:${id}`, key: ['project', id],
      sha256: createHash('sha256').update(source).digest('hex'), dependencies: [] });
  }
  if (sourceBytes < 100_000_000) throw new Error('C6 fixture must contain at least 100 MB of source bytes');
  process.stderr.write(`C6_CORPUS_DOCUMENTS=5000 BYTES=${sourceBytes}\n`);
  writeFileSync(join(project, 'package.json'), '{"scripts":{"test":"vitest"},"packageManager":"pnpm@12.30.1"}');
  writeFileSync(join(project, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  const disk = directoryKnowledgeSource([{ packId: 'project', directory: pack }]);
  const facts = directoryProjectFacts('project', project);
  let sourceSnapshotReads = 0, factSnapshotReads = 0, factFilesRead = 0;
  const startIndex = performance.now();
  index = openKnowledgeIndex({ cacheDirectory: join(root, 'cache'),
    sources: { ...disk, read: () => { sourceSnapshotReads++; return disk.read(); } },
    projectFacts: { ...facts, read: () => { factSnapshotReads++; const result = facts.read(); factFilesRead += result.size; return result; } },
    evidence: { context, read: () => ({ contents: confirmations }) } });
  const initialIndexMs = performance.now() - startIndex;
  process.stderr.write(`C6_INITIAL_INDEX_MS=${initialIndexMs.toFixed(3)}\n`);
  if (index.opening.updated !== 5000) throw new Error('C6 must index exactly 5000 source documents');
  // Warm-up is outside reported query samples; every measured search still reads/hashes all files.
  index.search('缓存', { limit: 20, literalScanLimit: 10000 });
  const timings: number[] = [];
  const results: { query: string; found: boolean; ms: number }[] = [];
  let found = 0;
  const readsBeforeQueries = sourceSnapshotReads;
  for (let round = 0; round < 2; round++) for (const value of cases) {
    const started = performance.now();
    const result = index.search(value.query, { limit: 20, literalScanLimit: 10000 });
    const ms = performance.now() - started;
    const expected = `doc-${String(value.id).padStart(4, '0')}`;
    const recalled = result.hits.some(hit => hit.document.key?.[1] === expected);
    if (result.ftsScanTruncated || result.literalScanTruncated) throw new Error('C6 candidate coverage was truncated');
    if (recalled) found++;
    timings.push(ms); results.push({ query: value.query, found: recalled, ms });
  }
  const positiveSnapshotReads = sourceSnapshotReads - readsBeforeQueries;
  const negatives = ['a-b', 'C+--'];
  const falsePositiveQueries = negatives.filter(query => index!.search(query, { literalScanLimit: 10000 }).hits.length > 0);
  const p95 = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!;
  const factsTimes: number[] = [];
  const factReadsBefore = factSnapshotReads, factFilesBefore = factFilesRead;
  for (let i = 0; i < 12; i++) {
    const started = performance.now();
    const result = index.lookup_facts('scripts.test');
    factsTimes.push(performance.now() - started);
    if (result.facts.length !== 1 || result.facts[0]?.level !== 'declared') throw new Error('Declared fact lookup failed');
  }
  const discoveryCalls = { list: 0, git: 0, fileRead: 0 };
  const discoveryTimes: number[] = [];
  const discoveryPort = { list: async (path: string) => { discoveryCalls.list++; return nodeProjectDiscoveryPort.list(path); },
    git: async (path: string) => { discoveryCalls.git++; return nodeProjectDiscoveryPort.git(path); },
    read: async (path: string, file: string) => { discoveryCalls.fileRead++; return nodeProjectDiscoveryPort.read!(path, file); } };
  for (let i = 0; i < 12; i++) {
    const started = performance.now(); const card = await discoverProject(project, discoveryPort);
    discoveryTimes.push(performance.now() - started);
    if (!card.facts.some(fact => fact.kind === 'script')) throw new Error('Discovery comparison did not return declared facts');
  }
  const report = { corpus: { documents: 5000, sourceBytes, synthetic: true, padding: '410 neutral 49-character ASCII words per document' },
    runtime: { node: process.version, platform: process.platform }, initialIndexMs,
    retrieval: { k: 20, samples: timings.length, recallAtK: found / timings.length, p95Ms: p95(timings),
      percentile: 'nearest-rank', positiveSnapshotReads, fullSnapshotReads: sourceSnapshotReads - readsBeforeQueries,
      falsePositiveQueries, candidates: 10000, results },
    facts: { samples: 12, lookupP95Ms: p95(factsTimes), lookupSnapshotReads: factSnapshotReads - factReadsBefore,
      lookupDeclarationFileReads: factFilesRead - factFilesBefore, lookupGitProbes: 0,
      discoveryP95Ms: p95(discoveryTimes), discoveryCalls,
      note: 'Public boundary counters; lookup still hashes current declaration files. No physical I/O savings are inferred.' } };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (found !== timings.length || falsePositiveQueries.length) throw new Error('C6 retrieval acceptance failed');
} finally { index?.close(); rmSync(root, { recursive: true, force: true }); }
