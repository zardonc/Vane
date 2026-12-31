import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { git, text } from '../src/workspace/delivery-git.js';
import { protectedGitDigest } from '../src/workspace/dispatch.js';
import type { WorkspaceRecord } from '../src/workspace/types.js';

const launches=vi.hoisted(()=>[] as {file:string;args:readonly string[]}[]);
vi.mock('node:child_process',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:child_process')>();
  const {promisify}=await import('node:util');
  const execute=promisify(actual.execFile);
  const wrapped=Object.assign((...args:Parameters<typeof actual.execFile>)=>actual.execFile(...args),{
    [promisify.custom]:async(...args:Parameters<typeof execute>)=>{
      launches.push({file:args[0],args:args[1] as readonly string[]});return execute(...args);
    },
  });
  return {...actual,execFile:wrapped};
});

test('W10 every protected digest Git launch disables hooks, automatic GC and maintenance, including linked git-dir lookup',async()=>{
  const parent=resolve('target/pr34-ns-repair/digest-fixtures');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'case-')),source=join(root,'source'),copy=join(root,'copy');await mkdir(source);
  await git(source,['init','-b','main']);await git(source,['commit','--allow-empty','-m','baseline']);
  await git(source,['config','maintenance.auto','true']);await git(source,['config','gc.auto','1']);
  await git(source,['worktree','add','--detach',copy,await text(source,['rev-parse','HEAD'])]);
  const record={sourceCwd:source,cwd:copy,commonDir:await realpath(join(source,'.git'))} as WorkspaceRecord;
  launches.length=0;
  expect(await protectedGitDigest(record)).toMatch(/^[a-f0-9]{64}$/);
  expect(launches.length).toBeGreaterThan(2);
  const prefix=['-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0'];
  for(const launch of launches){expect(launch.file).toBe('git');expect(launch.args.slice(0,6)).toEqual(prefix);}
  expect(launches.filter(({args})=>args.includes('--git-dir')).map(({args})=>args)).toEqual([
    [...prefix,'-C',copy,'rev-parse','--git-dir'],
  ]);
  expect(launches.find(({args})=>args.includes('for-each-ref'))?.args).toEqual([
    ...prefix,'-C',source,'for-each-ref','--format=%(refname):%(objectname)',
  ]);
});
