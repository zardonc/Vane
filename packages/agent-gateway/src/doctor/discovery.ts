import { posix, win32 } from 'node:path';

export interface ExecutableDiscoveryOptions {
  readonly platform: 'win32' | 'posix';
  readonly searchPath: string;
  readonly pathExt?: string;
  /** Host checks existence and executable permissions; no credential/config access. */
  readonly isExecutable: (path: string) => Promise<boolean>;
}

/** PATH order is retained. Empty/relative directories never imply the current directory. */
export async function discoverExecutables(command: string, options: ExecutableDiscoveryOptions): Promise<readonly string[]> {
  const path = options.platform === 'win32' ? win32 : posix;
  const windows = options.platform === 'win32';
  if (!command.trim()) return Object.freeze([]);
  const extensions = windows && !path.extname(command)
    ? [...new Set((options.pathExt ?? '.EXE;.CMD;.BAT;.PS1').split(';').filter((extension) => /^\.[a-z0-9]+$/i.test(extension)))]
    : [''];
  const bases = path.isAbsolute(command) ? [path.normalize(command)]
    : command.includes('/') || command.includes('\\') ? []
      : options.searchPath.split(windows ? ';' : ':').map((directory) => directory.replace(/^"(.*)"$/, '$1'))
        .filter((directory) => path.isAbsolute(directory)).map((directory) => path.join(directory, command));
  const found: string[] = [];
  const visited = new Set<string>();
  for (const base of bases) for (const extension of extensions) {
    const candidate = base + extension;
    const key = windows ? candidate.toLowerCase() : candidate;
    if (visited.has(key)) continue;
    visited.add(key);
    try { if (await options.isExecutable(candidate)) found.push(candidate); }
    catch { /* An inaccessible candidate does not prevent discovery of later PATH entries. */ }
  }
  return Object.freeze(found);
}
