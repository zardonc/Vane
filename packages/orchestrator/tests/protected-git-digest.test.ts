import { mkdir, mkdtemp, realpath, readFile, writeFile, link, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { git, text } from '../src/workspace/delivery-git.js';
import { protectedGitDigest } from '../src/workspace/dispatch.js';
import type { WorkspaceRecord } from '../src/workspace/types.js';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService } from '../src/workspace/service.js';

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
  const prefix=['-c','core.hooksPath=','-c','core.fsmonitor=false','-c','gc.auto=0','-c','maintenance.auto=0'];
  for(const launch of launches){expect(launch.file).toBe('git');expect(launch.args.slice(0,prefix.length)).toEqual(prefix);}
  expect(launches.filter(({args})=>args.includes('--git-dir')).map(({args})=>args)).toEqual([
    [...prefix,'-C',copy,'rev-parse','--git-dir'],
  ]);
  expect(launches.find(({args})=>args.includes('for-each-ref'))?.args).toEqual([
    ...prefix,'-C',source,'for-each-ref','--format=%(refname):%(objectname):%(symref)',
  ]);
});


async function siblingFixture(){
  const parent=resolve('target/pr34-ns-repair/sibling-fixtures');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'case-')),source=join(root,'source');await mkdir(source);
  await git(source,['init','-b','main']);await git(source,['config','core.autocrlf','false']);
  await writeFile(join(source,'code'),'baseline');await git(source,['add','.']);await git(source,['commit','-m','baseline']);
  const sha=await text(source,['rev-parse','HEAD']),store=new RuntimeStore(join(root,'runtime.db'));
  store.putProject({id:'p',name:'p',cwd:source});for(const id of ['a','b'])store.putTask({id,projectId:'p',kind:'general',cwd:source});
  const locks={async acquire(){return {release:async()=>{},onLost:()=>{}};}},service=new WorkspaceService(store,{locks});
  const request=(id:string)=>({taskId:id,workspaceId:id,operationId:`op-${id}`,sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'control')});
  const a=await service.prepare(request('a'));
  return {root,source,sha,store,service,a,prepareB:()=>service.prepare(request('b')),digest:()=>protectedGitDigest(a,[],false,store),close:async()=>{await service.close();store.close();}};
}

test('W10 a later independent sibling preparation without delivery cannot create protected main drift',async()=>{
  const f=await siblingFixture();try{
    const before=await f.digest(),index=await readFile(join(f.a.commonDir,'index'));
    const b=await f.prepareB();expect(b.phase).toBe('ready');expect(b.payload.delivery).toBeUndefined();
    expect(await text(f.source,['rev-parse',`refs/vane/baselines/${b.lastOpId}`])).toBe(f.sha);
    expect(await text(f.source,['rev-parse',`refs/vane/runs/${b.id}`])).toBe(f.sha);
    expect(await f.digest()).toBe(before);expect(await readFile(join(f.a.commonDir,'index'))).toEqual(index);
    expect(await text(f.source,['rev-parse','HEAD'])).toBe(f.sha);
  }finally{await f.close();}
});

test('W10 sibling pin exclusions require exact direct single-link references at the ledger SHA',async()=>{
  const f=await siblingFixture();try{
    const b=await f.prepareB(),before=await f.digest(),baseRef=`refs/vane/baselines/${b.lastOpId}`,runRef=`refs/vane/runs/${b.id}`;
    const alternate=await text(f.source,['commit-tree',await text(f.source,['rev-parse','HEAD^{tree}']),'-p',f.sha,'-m','alternate']);
    for(const ref of [baseRef,runRef]){
      await git(f.source,['update-ref','--no-deref',ref,alternate]);await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
      await git(f.source,['update-ref','--no-deref',ref,f.sha]);
    }
    await git(f.source,['update-ref','--no-deref','-d',baseRef]);await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
    await git(f.source,['update-ref','--no-deref',baseRef,f.sha]);
    await git(f.source,['symbolic-ref',runRef,'refs/heads/main']);await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
    await git(f.source,['update-ref','--no-deref','-d',runRef]);await git(f.source,['update-ref','--no-deref',runRef,f.sha]);
    const path=join(f.a.commonDir,runRef),bytes=await readFile(path),other=join(f.root,'linked-ref');await writeFile(other,bytes);await unlink(path);await link(other,path);
    await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');await unlink(path);await writeFile(path,bytes);
    expect(await f.digest()).toBe(before);
  }finally{await f.close();}
});

test('W10 partial preparation permits only ledger-bound pins and preserves all other protected state',async()=>{
  const f=await siblingFixture();try{
    const b=await f.prepareB(),before=await f.digest(),partial={...b,id:'partial',taskId:'partial',lastOpId:'op-partial',phase:'occupied'} as WorkspaceRecord;
    const view={listWorkspaces:()=>[f.a,b,partial]} as RuntimeStore,digest=()=>protectedGitDigest(f.a,[],false,view);
    expect(await digest()).toBe(before);
    await git(f.source,['update-ref','--no-deref','refs/vane/baselines/op-partial',f.sha]);expect(await digest()).toBe(before);
    const alternate=await text(f.source,['commit-tree',await text(f.source,['rev-parse','HEAD^{tree}']),'-p',f.sha,'-m','alternate']);
    await git(f.source,['update-ref','--no-deref','refs/vane/runs/partial',alternate]);await expect(digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
    await git(f.source,['update-ref','--no-deref','-d','refs/vane/baselines/op-partial']);await git(f.source,['update-ref','--no-deref','-d','refs/vane/runs/partial']);
    const malformed={...b,payload:{...b.payload,selectedCommit:alternate}};
    await expect(protectedGitDigest(f.a,[],false,{listWorkspaces:()=>[f.a,malformed]} as RuntimeStore)).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_IDENTITY');
    for(const ref of ['refs/heads/unapproved','refs/vane/runs/unknown','refs/vane/baselines/unbound']){
      await git(f.source,['update-ref','--no-deref',ref,f.sha]);expect(await f.digest()).not.toBe(before);await git(f.source,['update-ref','--no-deref','-d',ref]);
    }
    const own=`refs/vane/baselines/${f.a.lastOpId}`;await git(f.source,['update-ref','--no-deref',own,alternate]);expect(await f.digest()).not.toBe(before);await git(f.source,['update-ref','--no-deref',own,f.sha]);
    const code=join(f.source,'code'),bytes=await readFile(code);await writeFile(code,'changed');expect(await f.digest()).not.toBe(before);await writeFile(code,bytes);
    const config=join(f.a.commonDir,'config'),configuration=await readFile(config);await git(f.source,['config','vane.unapproved','changed']);expect(await f.digest()).not.toBe(before);await writeFile(config,configuration);
    expect(await f.digest()).toBe(before);
  }finally{await f.close();}
});
