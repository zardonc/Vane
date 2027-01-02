import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

/** Preserve the public cleanup error's safe metadata, never subprocess content. */
export async function captureCleanup<T>(label: string, action: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await action(); }
  catch (error) {
    const directory = process.env.VANE_TEST_CLEANUP_EVIDENCE_DIR;
    if (directory) {
      const cause = error instanceof Error && error.cause && typeof error.cause === 'object' ? error.cause as Record<string, unknown> : {};
      const safe: Record<string, unknown> = {};
      for (const key of ['phase', 'killExitCode', 'exitCode', 'signalCode', 'remainingOwned', 'inventory', 'reason', 'elapsedMs']) {
        const value = cause[key];
        if (value === null || typeof value === 'number' || typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)
          || Array.isArray(value) && value.every(item => typeof item === 'number')) safe[key] = value;
      }
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${label}-${process.pid}-${Date.now()}.json`), JSON.stringify({ label, elapsedMs: performance.now() - started,
        code: error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'cleanup_error', cause: safe }, null, 2));
    }
    throw error;
  }
}
