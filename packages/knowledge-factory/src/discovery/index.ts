import { execFile } from 'node:child_process';
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { freezeValue } from '../okf/values.js';
import { readDeclaredFacts, type ProjectDeclaredFact } from './facts.js';
export type { ProjectDeclaredFact, ProjectFactSource } from './facts.js';

export interface DiscoveryEntry {
  readonly name: string;
  readonly kind: 'file' | 'directory' | 'other';
}
export interface ProjectGitSummary {
  readonly isRepository: boolean | null;
  readonly root?: string;
  readonly status?: string;
}
export interface ProjectPreflightCard {
  readonly mode: 'sidecar-read-only';
  readonly projectPath: string;
  readonly readmePaths: readonly string[];
  readonly docsPaths: readonly string[];
  readonly agentInstructionPaths: readonly string[];
  readonly packManifestPaths: readonly string[];
  readonly git: ProjectGitSummary;
  readonly facts: readonly ProjectDeclaredFact[];
  readonly warnings: readonly string[];
}
/** Read-only system boundary. Implementations must never initialize or write projects. */
export interface ProjectDiscoveryPort {
  readonly list: (root: string) => Promise<readonly DiscoveryEntry[]>;
  readonly git: (root: string) => Promise<ProjectGitSummary>;
  readonly read?: (root: string, path: string) => Promise<Uint8Array | null>;
}
const run = promisify(execFile);
async function readGit(root: string): Promise<ProjectGitSummary> {
  const options = { windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } };
  const base = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', root];
  try {
    const location = await run('git', [...base, 'rev-parse', '--show-toplevel'], options);
    const status = await run('git', [...base, 'status', '--porcelain=v1', '--untracked-files=all'], options);
    return Object.freeze({ isRepository: true, root: location.stdout.trim(), status: status.stdout });
  } catch (error) {
    if ((error as { stderr?: string }).stderr?.includes('not a git repository')) {
      return Object.freeze({ isRepository: false });
    }
    throw error;
  }
}
export const nodeProjectDiscoveryPort: ProjectDiscoveryPort = Object.freeze({
  async list(root: string) {
    if (!(await stat(root)).isDirectory()) throw new Error('Project path must be a directory');
    const entries = await readdir(root, { withFileTypes: true });
    return entries.map(entry => Object.freeze({ name: entry.name,
      kind: entry.isFile() ? 'file' as const : entry.isDirectory() ? 'directory' as const : 'other' as const }));
  },
  git: readGit,
  async read(root: string, path: string) {
    if (!path || path === '.' || path === '..' || /[/\\\0]/.test(path)) throw new Error('Discovery declaration path must be a top-level filename');
    const file = resolve(root, path);
    const current = await lstat(file);
    if (!current.isFile() || current.isSymbolicLink() || current.nlink > 1) throw new Error('Discovery refuses unknown file links or aliases');
    return readFile(file);
  },
});
export async function discoverProject(
  projectPath: string, port: ProjectDiscoveryPort = nodeProjectDiscoveryPort,
): Promise<ProjectPreflightCard> {
  const root = resolve(projectPath);
  const entries = await port.list(root);
  const select = (kind: DiscoveryEntry['kind'], pattern: RegExp) => Object.freeze(entries
    .filter(entry => entry.kind === kind && pattern.test(entry.name)).map(entry => entry.name).sort());
  const warnings: string[] = [];
  const git = await port.git(root).catch(() => {
    warnings.push('Git inspection unavailable; repository status is unknown');
    return Object.freeze({ isRepository: null });
  });
  const facts = await readDeclaredFacts(root, entries, port.read, warnings);
  return freezeValue({ mode: 'sidecar-read-only', projectPath: root,
    readmePaths: select('file', /^readme(?:\.[^/]+)?$/i), docsPaths: select('directory', /^docs$/i),
    agentInstructionPaths: select('file', /^(?:AGENTS|CLAUDE)\.md$/i),
    packManifestPaths: select('file', /^okf-pack\.yaml$/i),
    git: Object.freeze({ ...git }), facts, warnings: Object.freeze(warnings) });
}
