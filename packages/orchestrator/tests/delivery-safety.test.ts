import { writeFileSync, mkdirSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { fixture } from './delivery-fixture.js';

for(const scenario of ['collision','target','candidate'])test.skipIf(process.platform!=='win32')(`C4/T03 ${scenario} changes at branch publication preserve all user refs and refuse verified delivery`,async()=>{
  let mutate=()=>{};
  const f=await fixture({checkpoint:async phase=>{if(phase==='before_branch')mutate();}});
  try{writeFileSync(join(f.copy.cwd,'code'),'result');await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:scenario,identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const branch=`refs/heads/vane/t-${scenario}`;
    const alternate=f.git(f.source,'commit-tree',f.git(f.source,'rev-parse',`${f.sha}^{tree}`),'-p',f.sha,'-m','external ref');
    mutate=()=>{if(scenario==='collision')f.git(f.source,'update-ref',branch,alternate);else if(scenario==='target')f.git(f.source,'update-ref','refs/heads/main',alternate);else writeFileSync(join(artifact.directory,'candidate','code'),'external after validation');};
    const result=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});
    expect(result.phase).toBe('pending');expect(result.candidate?.exitCode).toBe(0);expect(f.tasks.require('t').state).not.toBe('done');
    if(scenario==='collision')expect(f.git(f.source,'rev-parse',branch)).toBe(alternate);else expect(f.git(f.source,'for-each-ref','--format=%(refname)',branch)).toBe('');
    if(scenario==='target')expect(f.git(f.source,'rev-parse','refs/heads/main')).toBe(alternate);else expect(f.git(f.source,'rev-parse','refs/heads/main')).toBe(f.sha);
    expect(existsSync(join(artifact.directory,'baseline.patch'))).toBe(true);expect(readFileSync(join(f.copy.cwd,'code'),'utf8')).toBe('result');
  }finally{await f.close();}
});

for(const scenario of ['hook','config','managed-ref'])test.skipIf(process.platform!=='win32')(`W10 protected ${scenario} drift after stop refuses freeze and preserves external changes`,async()=>{
  const f=await fixture();try{await f.stop();
    if(scenario==='hook'){mkdirSync(join(f.source,'.git','hooks'),{recursive:true});writeFileSync(join(f.source,'.git','hooks','post-checkout'),'external hook');}
    else if(scenario==='config')f.git(f.source,'config','fixture.external','changed');else f.git(f.source,'update-ref','-d','refs/vane/runs/w');
    await expect(f.delivery.freeze({workspaceId:'w',artifactId:scenario,identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow();
    expect(existsSync(f.copy.cwd)).toBe(true);expect(f.tasks.require('t').state).not.toBe('done');expect(f.git(f.source,'rev-parse','refs/heads/main')).toBe(f.sha);
    if(scenario==='hook')expect(readFileSync(join(f.source,'.git','hooks','post-checkout'),'utf8')).toBe('external hook');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W11 replaced Workspace directory and tampered sidecar refuse recycle while both directories survive',async()=>{
  const f=await fixture();try{await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'replace',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});await f.delivery.markCleanup('w',artifact.manifest!.createdAt+7*86400000);
    const sidecar=join(f.copy.controlRoot,'.meta','workspaces','w.json'),bytes=readFileSync(sidecar);writeFileSync(sidecar,'{}');
    const request={workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,authorization:'recycle_verified_workspace' as const};
    await expect(f.delivery.recycle(request)).rejects.toThrow('SIDECAR_CHANGED');writeFileSync(sidecar,bytes);
    const original=f.copy.cwd+'-preserved';renameSync(f.copy.cwd,original);mkdirSync(f.copy.cwd);writeFileSync(join(f.copy.cwd,'foreign'),'never delete');
    await expect(f.delivery.recycle(request)).rejects.toThrow();expect(readFileSync(join(f.copy.cwd,'foreign'),'utf8')).toBe('never delete');expect(readFileSync(join(original,'code'),'utf8')).toBe('base\r\n');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 concurrent freeze calls perform one operation and preserve a single immutable artifact',async()=>{
  const f=await fixture();try{await f.stop();const request={workspaceId:'w',artifactId:'one',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha};
    const results=await Promise.allSettled([f.delivery.freeze(request),f.delivery.freeze({...request,artifactId:'two'})]);
    expect(results.map(value=>value.status)).toEqual(['fulfilled','rejected']);expect(f.delivery.get('w')?.artifactId).toBe('one');expect(f.git(f.source,'for-each-ref','--format=%(refname)','refs/vane/artifacts')).toBe('refs/vane/artifacts/one');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 new untracked files in protected main directory refuse freeze and survive unchanged',async()=>{
  const f=await fixture();try{await f.stop();writeFileSync(join(f.source,'external-new'),'external main edit');
    await expect(f.delivery.freeze({workspaceId:'w',artifactId:'external-main',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('PROTECTED');
    expect(readFileSync(join(f.source,'external-new'),'utf8')).toBe('external main edit');expect(f.tasks.require('t').state).not.toBe('done');
  }finally{await f.close();}
});
