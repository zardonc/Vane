import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { initializeKit, freezeExperiment, checkKit } from '../../../scripts/phase1a-validation-kit.js';

test('human kit is reviewable while incomplete and refuses freezing or overwriting human records', () => {
  const base = resolve('target/issue-33/kit-tests'); mkdirSync(base, { recursive: true }); const directory = mkdtempSync(join(base, 'pending-'));
  initializeKit(directory); expect(checkKit(directory).status).toBe('pending'); expect(() => freezeExperiment(directory)).toThrow('PRETRIAL_FIELDS_PENDING');
  const original = readFileSync(join(directory, 'experiment.json'), 'utf8');
  expect(() => initializeKit(directory)).toThrow('KIT_EXISTS'); expect(readFileSync(join(directory, 'experiment.json'), 'utf8')).toBe(original);
  const decision = JSON.parse(readFileSync(join(directory, 'decision.json'), 'utf8')); decision.status = 'continue';
  writeFileSync(join(directory, 'decision.json'), JSON.stringify(decision)); const result = checkKit(directory);
  expect(result.status).toBe('pending'); expect(result.missing).toContain('pretrial experiment seal required');
});
