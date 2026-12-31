import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

test('public evidence seal refuses source changes during checks and binds unchanged files to the commit', () => {
  const directory = resolve('target/issue-32-repair/seal-fixtures'); mkdirSync(directory, { recursive: true });
  const output = mkdtempSync(join(directory, 'case-'));
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean).sort();
  const files = paths.filter(path => existsSync(path) && statSync(path).isFile()).map(path => ({ path,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }));
  const receipt = { sourceBefore: { files: [{ path: 'package.json', sha256: '0'.repeat(64) }] }, sourceAfter: { files } };
  const receiptPath = join(output, 'receipt.json'); writeFileSync(receiptPath, JSON.stringify(receipt));
  const run = () => spawnSync(process.execPath, ['scripts/collect-phase1a-evidence.mjs', '--seal'], {
    cwd: process.cwd(), env: { ...process.env, VANE_EVIDENCE_OUTPUT_DIR: output }, encoding: 'utf8', windowsHide: true });
  const refused = run(); expect(refused.status).toBe(1); expect(refused.stderr).toContain('SOURCE_CHANGED_SINCE_CHECKS');
  expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toEqual(receipt);
  receipt.sourceBefore.files = files; writeFileSync(receiptPath, JSON.stringify(receipt));
  const sealed = run(); expect(sealed.status, sealed.stderr).toBe(0);
  const result = JSON.parse(readFileSync(receiptPath, 'utf8')) as { commit: string; sealedSource: { files: unknown[] } };
  expect(result.commit).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim());
  expect(result.sealedSource.files).toEqual(files);
});
