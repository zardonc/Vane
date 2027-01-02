import { execFileSync } from 'node:child_process';
import { readFileSync,writeFileSync,renameSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { expect,test } from 'vitest';
import { fixture } from './delivery-fixture.js';

test.skipIf(process.platform!=='win32')('W10 newly staged binary files and staged renames are part of the complete result; real copy index stays byte-identical',async()=>{
  const f=await fixture();try{
    const bytes=Buffer.from([0,255,128,10]);writeFileSync(join(f.copy.cwd,'staged.bin'),bytes);renameSync(join(f.copy.cwd,'old'),join(f.copy.cwd,'staged-rename'));f.git(f.copy.cwd,'add','--all');
    const indexPath=resolve(f.copy.cwd,f.git(f.copy.cwd,'rev-parse','--git-path','index')),before=readFileSync(indexPath);await f.stop();
    const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'staged',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    expect(execFileSync('git',['-C',f.source,'show',`${artifact.manifest!.resultSha}:staged.bin`])).toEqual(bytes);
    expect(f.git(f.source,'show',`${artifact.manifest!.resultSha}:staged-rename`)).toBe('rename me');expect(f.git(f.source,'ls-tree','--name-only',artifact.manifest!.resultSha).split('\n')).not.toContain('old');
    expect(readFileSync(indexPath)).toEqual(before);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 changes to otherwise unlisted Git control metadata refuse freeze and are preserved',async()=>{
  const f=await fixture();try{await f.stop();writeFileSync(join(f.source,'.git','description'),'external Git metadata');
    await expect(f.delivery.freeze({workspaceId:'w',artifactId:'metadata',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('PROTECTED');
    expect(readFileSync(join(f.source,'.git','description'),'utf8')).toBe('external Git metadata');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 Windows case-colliding result paths preserve source instead of publishing an impossible tree',async()=>{
  const f=await fixture({configure:(source,git)=>{git(source,'config','core.ignorecase','false');}});try{
    renameSync(join(f.copy.cwd,'code'),join(f.copy.cwd,'CODE'));writeFileSync(join(f.copy.cwd,'CODE'),'case change');await f.stop();
    await expect(f.delivery.freeze({workspaceId:'w',artifactId:'collision',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('PATH_COLLISION');
    expect(readFileSync(join(f.copy.cwd,'CODE'),'utf8')).toBe('case change');expect(f.delivery.get('w')?.phase).toBe('preserved');
  }finally{await f.close();}
});
