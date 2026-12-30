import { expect, test } from 'vitest';
import { identitySchema } from './request-schemas.js';

test('execution control schema requires every field of the six-part identity', () => {
  const identity = { workspaceId: 'w', ownerIncarnation: 'o', runId: 'r', runEpoch: 1, expectedTurnId: 't', requirementRevision: 1 };
  expect(identitySchema.safeParse(identity).success).toBe(true);
  for (const key of Object.keys(identity)) {
    const incomplete: Record<string, unknown> = { ...identity };
    delete incomplete[key];
    expect(identitySchema.safeParse(incomplete).success, key).toBe(false);
  }
});
