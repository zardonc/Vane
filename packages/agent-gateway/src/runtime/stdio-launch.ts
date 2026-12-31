import { createHash } from 'node:crypto';

/** The fixed supervisor may relay only the provider command approved by the host. */
export function stdioLaunchEnvironment(env?: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const result = Object.fromEntries(Object.entries(env ?? process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  delete result.VANE_OWNED_STDIO_PORT; delete result.VANE_OWNED_STDIO_TOKEN; delete result.VANE_OWNED_STDIO_LAUNCH_SHA256;
  return result;
}
export function stdioLaunchDigest(command: string, args: readonly string[], cwd: string, env: Readonly<NodeJS.ProcessEnv>): string {
  const entries = Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string').sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return createHash('sha256').update(JSON.stringify([command, [...args], cwd, entries])).digest('hex');
}
