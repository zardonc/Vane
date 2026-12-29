import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { executionBasis } from './execution-evidence.js';

test.each([
  "// import this constructor arguments process require\nrequire('node:test')('ok',()=>require('node:assert/strict').equal(1,1));",
  "require('node:test')('import this constructor arguments process require',()=>require('node:assert/strict').equal('process','process'));",
  "function answer(value){return value+1;} require('node:test')('helper',()=>require('node:assert/strict').equal(answer(1),2));",
  "const values=[1,2]; require('node:test')('array helper',()=>require('node:assert/strict').equal(values.map(x=>x+1).join(','),'2,3'));",
])('execution source coverage ignores inert text and accepts closed local helpers: %s', source => {
  const root = mkdtempSync(join(tmpdir(), 'vane-source-coverage-'));
  try {
    writeFileSync(join(root, 'test.cjs'), source);
    expect(executionBasis(root).reason).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each([
  "require('node:test')('env',()=>require('node:assert/strict').equal(process.env.INPUT,'value'));",
  "const load=require; load('node:test')('alias',()=>{});",
  "require('node:test')('ambient',()=>require('node:assert/strict').equal(globalThis['INPUT'],'value'));",
  "function unrelated(process){return process;} require('node:test')('scope',()=>require('node:assert/strict').equal(process.env.INPUT,'value'));",
])('execution source coverage still excludes unbound inputs: %s', source => {
  const root = mkdtempSync(join(tmpdir(), 'vane-source-unbound-'));
  try {
    writeFileSync(join(root, 'test.cjs'), source);
    expect(executionBasis(root).reason).toBe('OBSERVATION_DEPENDENCY_COVERAGE_UNKNOWN');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
