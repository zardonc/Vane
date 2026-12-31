import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, renameSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { acquireEntityLock } from '@vane/agent-gateway';
import { fixture, binary } from './delivery-fixture.js';
test.skipIf(process.platform!=='win32')('W10 complete stopped Workspace freezes exact unstaged/untracked binary/delete/rename bytes without changing user index or refs',async()=>{
  const f=await fixture();try{
    const index=readFileSync(join(f.source,'.git','index'));
    writeFileSync(join(f.copy.cwd,'code'),'result\r\n');writeFileSync(join(f.copy.cwd,'binary'),Buffer.from([0,255,13,10,128]));
    renameSync(join(f.copy.cwd,'old'),join(f.copy.cwd,'renamed'));unlinkSync(join(f.copy.cwd,'delete'));
    writeFileSync(join(f.copy.cwd,'.env'),'SECRET');mkdirSync(join(f.copy.cwd,'ignored'));writeFileSync(join(f.copy.cwd,'ignored','output'),'ignored');
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'a',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    expect(artifact.phase).toBe('frozen');expect(f.git(f.source,'show',`${artifact.manifest!.resultSha}:code`)).toBe('result');
    expect(execFileSync('git',['-C',f.source,'show',`${artifact.manifest!.resultSha}:binary`])).toEqual(Buffer.from([0,255,13,10,128]));
    expect(f.git(f.source,'ls-tree','--name-only',artifact.manifest!.resultSha).split('\n')).toEqual(['.gitignore','binary','code','renamed']);
    expect(f.git(f.source,'rev-parse','refs/vane/artifacts/a')).toBe(artifact.manifest!.resultSha);
    expect(readFileSync(join(f.source,'.git','index'))).toEqual(index);expect(f.git(f.source,'rev-parse','HEAD')).toBe(f.sha);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 unknown stop refuses freeze and retains native Workspace ownership against another owner',async()=>{
  const f=await fixture();try{
    await expect(f.delivery.freeze({workspaceId:'w',artifactId:'unknown',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('PHYSICAL_STOP_REQUIRED');
    await expect(acquireEntityLock(binary,f.copy.reservationPath,AbortSignal.timeout(100))).rejects.toThrow();
    expect(f.workspaces.get('w')?.payload.execution?.phase).toBe('finalized');expect(readFileSync(join(f.copy.cwd,'code'),'utf8')).toBe('base\r\n');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 interrupted freeze and external continued writes preserve staging, disk and unresolved operation',async()=>{
  let cwd='';const f=await fixture({checkpoint:async phase=>{if(phase==='before_pin')writeFileSync(join(cwd,'late'),'external write');}});cwd=f.copy.cwd;
  try{await f.stop();await expect(f.delivery.freeze({workspaceId:'w',artifactId:'changed',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('SOURCE_CHANGED');
    const preserved=f.delivery.get('w')!;expect(preserved.phase).toBe('preserved');expect(existsSync(join(preserved.directory,'manifest.json'))).toBe(true);
    expect(readFileSync(join(cwd,'late'),'utf8')).toBe('external write');await expect(f.delivery.freeze({workspaceId:'w',artifactId:'retry',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha})).rejects.toThrow('OPERATION_UNRESOLVED');
    expect(f.git(f.source,'rev-parse','HEAD')).toBe(f.sha);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('C4/T03 stale identity, target, requirements and tampered artifact cannot approve a Task',async()=>{
  const f=await fixture();try{await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'tamper',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const approve={workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'test-mechanism',note:'test mechanism'};
    await expect(f.delivery.approve({...approve,identity:{...f.identity,expectedTurnId:'late'}})).rejects.toThrow();
    await expect(f.delivery.approve({...approve,manifestSha256:'0'.repeat(64)})).rejects.toThrow('STALE_MANIFEST');
    const task=f.tasks.require('t');f.store.putTask({...task,goal:'changed without approval'});await expect(f.delivery.approve(approve)).rejects.toThrow('REQUIREMENTS_CHANGED');f.store.putTask(task);
    writeFileSync(join(artifact.directory,'manifest.json'),'{}');await expect(f.delivery.approve(approve)).rejects.toThrow('ARTIFACT_TAMPERED');
    expect(f.tasks.require('t').state).not.toBe('done');expect(f.workspaces.get('w')?.payload.delivery?.phase).toBe('frozen');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W10 tracked executable mode is frozen from the real index; unsupported file-to-directory changes preserve',async()=>{
  const f=await fixture();try{f.git(f.copy.cwd,'update-index','--chmod=+x','code');await f.stop();
    const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'mode',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    expect(f.git(f.source,'ls-tree',artifact.manifest!.resultSha,'code')).toMatch(/^100755 blob /);
  }finally{await f.close();}
  const g=await fixture();try{unlinkSync(join(g.copy.cwd,'code'));mkdirSync(join(g.copy.cwd,'code'));writeFileSync(join(g.copy.cwd,'code','child'),'preserve');await g.stop();
    await expect(g.delivery.freeze({workspaceId:'w',artifactId:'type',identity:g.identity,targetRef:'refs/heads/main',targetSha:g.sha})).rejects.toThrow('TYPE_UNVERIFIED');
    expect(readFileSync(join(g.copy.cwd,'code','child'),'utf8')).toBe('preserve');expect(g.delivery.get('w')?.phase).toBe('preserved');
  }finally{await g.close();}
});

test.skipIf(process.platform!=='win32')('T03 text replay with failed real command remains pending and preserves baseline patch',async()=>{
  const f=await fixture();try{writeFileSync(join(f.copy.cwd,'code'),'result');await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'failed',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const result=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(9)']});
    expect(result.phase).toBe('pending');expect(result.candidate?.exitCode).toBe(9);expect(result.error).toBe('DELIVERY_CANDIDATE_VALIDATION_FAILED');
    expect(f.git(f.source,'for-each-ref','--format=%(refname)','refs/heads/vane')).toBe('');await expect(f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'failed-branch',note:'cannot approve branch contract'})).rejects.toThrow('CONTRACT_PENDING');
    expect(readFileSync(join(result.directory,'baseline.patch'),'utf8')).toContain('result');expect(f.tasks.require('t').state).not.toBe('done');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('T03 non-independent replay is pending; only the explicit baseline-patch contract can accept preserved results',async()=>{
  const f=await fixture({targetCode:'conflicting target',contract:'baseline_patch'});try{writeFileSync(join(f.copy.cwd,'code'),'baseline dependent result');await f.stop();
    const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'dependent',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.targetSha});
    const result=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});
    expect(result.phase).toBe('pending');expect(result.candidate).toBeUndefined();expect(result.manifest?.targetSha).toBe(f.targetSha);expect(f.tasks.require('t').state).not.toBe('done');
    await f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'baseline-patch',note:'Accept baseline-dependent patch only; no run verification claim'});expect(f.tasks.require('t').state).toBe('done');
    expect(f.git(f.source,'for-each-ref','--format=%(refname)','refs/heads/vane')).toBe('');
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W11 new unfrozen ignored bytes and shared baselines refuse recycle without deleting anything',async()=>{
  const f=await fixture();try{await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'preserve',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});await f.delivery.markCleanup('w',artifact.manifest!.createdAt+7*86400000);
    mkdirSync(join(f.copy.cwd,'ignored'),{recursive:true});writeFileSync(join(f.copy.cwd,'ignored','new'),'external');
    await expect(f.delivery.recycle({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,authorization:'recycle_verified_workspace'})).rejects.toThrow('NEW_CHANGES_PRESERVED');
    f.tasks.create({id:'other',projectId:'p',runnerId:'r',goal:'other',cwd:f.source,sourceCwd:f.source});await f.workspaces.prepare({taskId:'other',workspaceId:'other',operationId:'other',sourceCwd:f.source,selectedCommit:f.sha,controlRoot:join(f.root,'.vane-wt')});
    await expect(f.delivery.recycle({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,authorization:'recycle_verified_workspace'})).rejects.toThrow();
    expect(existsSync(f.copy.cwd)).toBe(true);expect(readFileSync(join(f.copy.cwd,'ignored','new'),'utf8')).toBe('external');expect(f.git(f.source,'rev-parse','refs/heads/main')).toBe(f.sha);
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('W11 seven days only marks pending; explicit identity-bound recycle keeps artifacts, pins and user refs',async()=>{
  const f=await fixture();try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'recycle',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    expect((await f.delivery.markCleanup('w',artifact.manifest!.createdAt+7*86400000-1)).phase).toBe('frozen');
    expect((await f.delivery.markCleanup('w',artifact.manifest!.createdAt+7*86400000)).phase).toBe('cleanup_pending');
    expect(readFileSync(join(f.copy.cwd,'code'),'utf8')).toBe('base\r\n');
    const result=await f.delivery.recycle({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,authorization:'recycle_verified_workspace'});
    expect(result.phase).toBe('removed');expect(f.git(f.source,'rev-parse','refs/vane/artifacts/recycle')).toBe(artifact.manifest!.resultSha);
    expect(f.git(f.source,'rev-parse','refs/heads/main')).toBe(f.sha);expect(f.git(f.source,'worktree','list','--porcelain')).not.toContain(f.copy.cwd.replaceAll('\\','/'));
    expect(readFileSync(join(result.directory,'baseline.patch'))).toEqual(Buffer.alloc(0));
  }finally{await f.close();}
});

test.skipIf(process.platform!=='win32')('C4/T03 candidate runs against actual target and creates a unique branch only after verification; bound approval completes Task',async()=>{
  const f=await fixture();try{
    writeFileSync(join(f.copy.cwd,'code'),'candidate bytes');await f.stop();
    const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'verified',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const result=await f.delivery.verify({workspaceId:'w',manifestSha256:artifact.manifestSha256!,identity:f.identity,command:process.execPath,args:['-e',"if(require('fs').readFileSync('code','utf8')!=='candidate bytes')process.exit(8)"]});
    expect(result.phase).toBe('verified');expect(result.candidate?.exitCode).toBe(0);expect(result.candidate?.evidence.writerStopped).toBe(true);
    expect(f.git(f.source,'rev-parse',`${result.branch}^`)).toBe(f.sha);expect(f.tasks.require('t').state).not.toBe('done');
    expect(()=>f.tasks.review('t',f.identity,'accept','unbound')).toThrow('DELIVERY_APPROVAL_REQUIRED');
    await f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'automated-mechanism',note:'automated mechanism test'});
    expect(f.tasks.require('t').state).toBe('done');expect(f.tasks.require('t').handoff.verified).toContainEqual(expect.objectContaining({kind:'artifact_delivery',manifestSha256:artifact.manifestSha256,exitCode:0}));
  }finally{await f.close();}
});
