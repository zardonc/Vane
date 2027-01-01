import { mkdir,mkdtemp,readFile,writeFile,unlink,link,lstat } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { expect,test } from 'vitest';
import { git,text,hash } from '../src/workspace/delivery-git.js';
import { protectedGitDigest } from '../src/workspace/dispatch.js';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService } from '../src/workspace/service.js';
import type { ArtifactManifest,DeliveryRecord } from '../src/workspace/delivery-types.js';

async function fixture(){
  const parent=resolve('target/issue-30/delivery-ref-fixtures');await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'case-')),source=join(root,'source');await mkdir(source);
  await git(source,['init','-b','main']);await git(source,['config','core.autocrlf','false']);
  await git(source,['config','user.email','fixture@example.invalid']);await git(source,['config','user.name','fixture']);
  await writeFile(join(source,'code'),'baseline');await git(source,['add','.']);await git(source,['commit','-m','baseline']);
  const sha=await text(source,['rev-parse','HEAD']),tree=await text(source,['rev-parse','HEAD^{tree}']);
  const store=new RuntimeStore(join(root,'runtime.db'));store.putProject({id:'p',name:'p',cwd:source});
  for(const id of ['a','b'])store.putTask({id,projectId:'p',kind:'general',cwd:source});
  // OS locks and delivery/stop receipts are synthetic. Git references, filesystem
  // identities, Workspace persistence and the protected digest are real.
  const service=new WorkspaceService(store,{locks:{acquire:async()=>({release:async()=>{},onLost:()=>{}})}});
  const request=(id:string)=>({taskId:id,workspaceId:id,operationId:'op-'+id,sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'control')});
  const a=await service.prepare(request('a')),b=await service.prepare(request('b'));
  const digest=()=>protectedGitDigest(a,[],false,store),before=await digest();
  const identity={workspaceId:'b',ownerIncarnation:'synthetic-owner',runId:'run-b',runEpoch:1,expectedTurnId:'turn-b',requirementRevision:1};
  const refs=['refs/vane/artifacts/artifact-b','refs/vane/candidates/artifact-b','refs/heads/vane/b-artifact-b'];
  for(const ref of refs)await git(source,['update-ref','--no-deref',ref,sha]);
  const manifest:ArtifactManifest={schema:1,artifactId:'artifact-b',workspaceId:'b',taskId:'b',identity,baselineSha:sha,resultTree:tree,resultSha:sha,targetRef:'refs/heads/main',targetSha:sha,
    requirementRevision:1,requirementsDigest:hash('synthetic'),contract:'branch',files:[],patchSha256:hash(''),diskDigest:hash('synthetic'),createdAt:Date.now()};
  const delivery:DeliveryRecord={artifactId:'artifact-b',operationId:'delivery-b',phase:'verified',directory:join(b.controlRoot,'.meta','artifacts','artifact-b'),identity,manifest,manifestSha256:hash(JSON.stringify(manifest)),branch:refs[2],
    candidate:{cwd:b.cwd,targetSha:sha,treeSha:tree,commitSha:sha,command:process.execPath,args:[],exitCode:0,evidence:{type:'stopped',writerStopped:true,takeoverAllowed:false}}};
  await service.saveDelivery(b,delivery);
  expect(await digest()).toBe(before);
  const mainIndex=await readFile(join(a.commonDir,'index'));
  return {root,source,sha,a,refs,before,digest,mainIndex,close:async()=>{await service.close();store.close();}};
}

for(const kind of ['symbolic','hardlink'] as const){
  test('protected digest rejects same-SHA '+kind+' sibling delivery pins',async()=>{
    const f=await fixture();try{
      for(const ref of f.refs){
        const path=join(f.a.commonDir,ref),bytes=await readFile(path);
        if(kind==='symbolic')await git(f.source,['symbolic-ref',ref,ref===f.refs[1]?f.refs[0]!:f.refs[1]!]);
        else{const other=join(f.root,'linked-'+f.refs.indexOf(ref));await writeFile(other,bytes);await unlink(path);await link(other,path);expect((await lstat(path)).nlink).toBe(2);}
        expect(await text(f.source,['rev-parse',ref])).toBe(f.sha);
        await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');
        await unlink(path);await writeFile(path,bytes);expect(await f.digest()).toBe(f.before);
      }
      expect(await readFile(join(f.a.commonDir,'index'))).toEqual(f.mainIndex);expect(await text(f.source,['rev-parse','HEAD'])).toBe(f.sha);
    }finally{await f.close();}
  });
}

test('missing sibling delivery pins remain drift and restored direct pins are accepted',async()=>{
  const f=await fixture();try{
    for(const ref of f.refs){const path=join(f.a.commonDir,ref),bytes=await readFile(path);await unlink(path);
      await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_DELIVERY_REF_DRIFT');await writeFile(path,bytes);expect(await f.digest()).toBe(f.before);
    }
  }finally{await f.close();}
});

test('same-SHA hardlinked baseline pins retain their distinct drift classification',async()=>{
  const f=await fixture();try{
    const path=join(f.a.commonDir,'refs/vane/runs/b'),bytes=await readFile(path),other=join(f.root,'linked-baseline');
    await writeFile(other,bytes);await unlink(path);await link(other,path);
    expect(await text(f.source,['rev-parse','refs/vane/runs/b'])).toBe(f.sha);
    await expect(f.digest()).rejects.toThrow('WORKSPACE_MANAGED_BASELINE_REF_DRIFT');
    await unlink(path);await writeFile(path,bytes);expect(await f.digest()).toBe(f.before);
  }finally{await f.close();}
});

test('unknown Vane references remain visible to the protected digest',async()=>{
  const f=await fixture();try{
    await git(f.source,['update-ref','refs/vane/unregistered/result',f.sha]);expect(await f.digest()).not.toBe(f.before);
  }finally{await f.close();}
});
