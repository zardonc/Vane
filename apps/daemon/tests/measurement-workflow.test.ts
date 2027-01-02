import { expect, test } from 'vitest';
import { runH4b, runT02 } from '../../../scripts/phase1a-measured-workflow.js';

const supported = process.platform === 'win32' || process.platform === 'darwin';
test.skipIf(!supported)('H4b owned serial pilot measures public prepare/run/freeze/verify/export and preserves main', async () => {
  const result = await runH4b('serial');
  expect(result.outcome).toBe('passed'); expect(result.tasks).toHaveLength(3);
  expect(result.tasks.every(task => task.stopConfirmed && task.verified && task.exported)).toBe(true);
  expect(result.tasks.every(task => task.providerWorkMs > 0 && task.vaneRunElapsedMs > 0)).toBe(true);
  expect(result.before).toEqual(result.after);
  expect(result.human.integrationMs).toBeNull(); expect(result.decision).toBe('pending');
  expect(result.totalElapsedMs).toBeGreaterThan(0); expect(result.diskBytes).toBeGreaterThan(0);
}, 180_000); // Three complete native workloads; individual stop/CIM deadlines stay unchanged.

for (const mode of ['copies-2', 'copies-3'] as const) test.skipIf(!supported)(`H4b ${mode} owned pilot keeps two-running cap and immutable deliveries`, async () => {
  const result = await runH4b(mode);
  expect(result.outcome).toBe('passed'); expect(result.tasks).toHaveLength(3);
  expect(result.tasks.every(task => task.stopConfirmed && task.verified && task.exported)).toBe(true);
  expect(result.before).toEqual(result.after); expect(result.cleanupConfirmed).toBe(true);
  expect(result.maxRunning).toBe(2); if (mode === 'copies-3') expect(result.thirdCopyWaiting).toBe(true);
  expect(result.human.integrationMs).toBeNull(); expect(result.decision).toBe('pending');
}, 180_000);

test.skipIf(!supported)('T02 isolated Replay three-condition pilot retains all unknown human/vendor fields', async () => {
  const result = await runT02();
  expect(result.outcome).toBe('passed'); expect(result.conditions.map(record => record.condition).sort()).toEqual(['manual-same', 'original', 'vane']);
  expect(result.conditions.every(record => record.realModelRequests === 0 && record.human.organizationMs === null && record.vendorCache === null)).toBe(true);
  expect(result.decision).toBe('pending');
}, 180_000);
