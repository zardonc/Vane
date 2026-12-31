import { execFileSync } from 'node:child_process';
import { readFileSync,writeFileSync,renameSync,unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect,test } from 'vitest';
import { fixture } from './delivery-fixture.js';

test.skipIf(process.platform!=='win32')('C4/T03 candidate edits after successful verification cannot approve the old command receipt',async()=>{
  const f=await fixture();try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'candidate-edit',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const verified=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});expect(verified.phase).toBe('verified');
    writeFileSync(join(verified.candidate!.cwd,'code'),'changed after command exit');
    await expect(f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'candidate-edit-approval',note:'reject stale command receipt'})).rejects.toThrow('CANDIDATE_CHANGED');
    expect(f.tasks.require('t').state).not.toBe('done');expect(readFileSync(join(verified.candidate!.cwd,'code'),'utf8')).toBe('changed after command exit');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('C4/T03 mutated Git tree bytes cannot reuse an already verified manifest and approval identity',async()=>{
  const f=await fixture();let original='',backup='';try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'objects',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const verified=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});expect(verified.phase).toBe('verified');
    const index=join(f.root,'tamper.index'),env={...process.env,GIT_INDEX_FILE:index};
    const git=(args:string[],input?:Buffer)=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',f.source,...args],{windowsHide:true,env,...(input?{input}:{})});
    git(['read-tree',artifact.manifest!.resultTree]);const blob=artifact.manifest!.files.find(file=>file.path==='code')!.objectSha;git(['update-index','-z','--index-info'],Buffer.from(`100755 ${blob}\tcode\0`));
    const tree=git(['write-tree']).toString().trim(),object=(sha:string)=>join(f.source,'.git','objects',sha.slice(0,2),sha.slice(2));
    original=object(artifact.manifest!.resultTree);backup=join(f.root,'original-tree');renameSync(original,backup);writeFileSync(original,readFileSync(object(tree)));
    await expect(f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'mutated-tree-approval',note:'reject changed object bytes'})).rejects.toThrow('ARTIFACT_TAMPERED');
    expect(f.tasks.require('t').state).not.toBe('done');
  }finally{if(backup){unlinkSync(original);renameSync(backup,original);}await f.close();}
});
