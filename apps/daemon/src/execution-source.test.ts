import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { executionBasis } from './execution-evidence.js';

test('named class expressions bind their name only inside the class', () => {
  const root = mkdtempSync(join(tmpdir(), 'vane-named-class-'));
  try {
    const local = "const Answer=class Local{static value(){return Local.answer;}static answer=42;};";
    writeFileSync(join(root, 'test.cjs'), `${local}require('node:test')('named class',()=>require('node:assert/strict').equal(Answer.value(),42));`);
    expect(executionBasis(root).reason).toBeUndefined();
    writeFileSync(join(root, 'test.cjs'), `${local}require('node:test')('outer input',()=>require('node:assert/strict').equal(Local.answer,42));`);
    expect(executionBasis(root).reason).toBe('OBSERVATION_DEPENDENCY_COVERAGE_UNKNOWN');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each([
  "// import this constructor arguments process require\nrequire('node:test')('ok',()=>require('node:assert/strict').equal(1,1));",
  "require('node:test')('import this constructor arguments process require',()=>require('node:assert/strict').equal('process','process'));",
  "function answer(value){return value+1;} require('node:test')('helper',()=>require('node:assert/strict').equal(answer(1),2));",
  "const values=[1,2]; require('node:test')('array helper',()=>require('node:assert/strict').equal(values.map(x=>x+1).join(','),'2,3'));",
  "const test=require('node:test');function double(test){return test*2;}test('lexical helper',()=>require('node:assert/strict').equal(double(2),4));",
  "const test=require('node:test');{const test=()=>1;test();}test('lexical block',()=>require('node:assert/strict').equal(1,1));",
  "function answer(value=1){var extra=1;return value+extra;}require('node:test')('default helper',()=>require('node:assert/strict').equal(answer()+Object.keys({a:1}).length,3));",
  "const {answer}={answer:42};require('node:test')('local pattern',()=>require('node:assert/strict').equal(answer,42));",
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
  "for(let require of []){} require('node:test')('lexical loop',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('/outside/input.txt','utf8'),'ok'));",
  "for(const process of []){} require('node:test')('lexical process',()=>require('node:assert/strict').ok(process.pid>0));",
  "for(let process;false;){} require('node:test')('lexical for',()=>require('node:assert/strict').ok(process.pid>0));",
  "for(const process in {}){} require('node:test')('lexical for-in',()=>require('node:assert/strict').ok(process.pid>0));",
  "switch(1){case 0:const process={pid:1};} require('node:test')('lexical switch',()=>require('node:assert/strict').ok(process.pid>0));",
  "var require; require('node:test')('wrapper loader',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('/outside/input.txt','utf8'),'ok'));",
  "var module; require('node:test')('wrapper module',()=>require('node:assert/strict').equal(module.require('node:fs').readFileSync('/outside/input.txt','utf8'),'ok'));",
  "require('node:test')('dynamic import',async()=>{const fs=await import('node:fs');require('node:assert/strict').equal(fs.readFileSync('/outside/input.txt','utf8'),'ok');});",
  "function read(input=require('node:fs').readFileSync('/outside/input.txt','utf8')){var require=()=>{};return input;}require('node:test')('default parameter',()=>require('node:assert/strict').equal(read(),'ok'));",
  "class Local{static{var process={};}}require('node:test')('static block',()=>require('node:assert/strict').ok(process.pid>0));",
  "class Local{static{let process={};}}require('node:test')('static lexical block',()=>require('node:assert/strict').ok(process.pid>0));",
  "const build=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>{}),'constructor').value;const input=build('return process')();require('node:test')('reflection',()=>require('node:assert/strict').ok(input.pid>0));",
  "const {constructor:build}=()=>{};const input=build('return process')();require('node:test')('pattern reflection',()=>require('node:assert/strict').ok(input.pid>0));",
  "const {['con'+'structor']:build}=()=>{};const input=build('return process')();require('node:test')('computed pattern',()=>require('node:assert/strict').ok(input.pid>0));",
  "const {getPrototypeOf:proto,getOwnPropertyDescriptor:descriptor}=Object;const build=descriptor(proto(()=>{}),'constructor').value;require('node:test')('method pattern',()=>require('node:assert/strict').ok(build('return process')().pid>0));",
])('execution source coverage still excludes unbound inputs: %s', source => {
  const root = mkdtempSync(join(tmpdir(), 'vane-source-unbound-'));
  try {
    writeFileSync(join(root, 'test.cjs'), source);
    expect(executionBasis(root).reason).toBe('OBSERVATION_DEPENDENCY_COVERAGE_UNKNOWN');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
