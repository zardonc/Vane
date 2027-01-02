import { cpSync,existsSync,lstatSync,readFileSync,renameSync } from 'node:fs';
import { join } from 'node:path';
import { NativeRuntimePlatform,type RuntimeEvidence,type RuntimePlatformPort } from '@vane/agent-gateway';
import { expect,test } from 'vitest';
import { binary,fixture } from './delivery-fixture.js';

test.skipIf(process.platform!=='win32').each([false,true])('candidate directory identity survives native verification (replacement=%s)',async replace=>{
  const native=new NativeRuntimePlatform(binary);let preserved='',candidateCwd='',originalIdentity='',swapped=false;
  const identity=(cwd:string)=>{const stat=lstatSync(cwd,{bigint:true});return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;};
  const runtime:RuntimePlatformPort={
    capabilities:()=>native.capabilities(),reconcile:request=>native.reconcile(request),
    async start(request){
      const owned=await native.start(request);candidateCwd=request.cwd;originalIdentity=identity(request.cwd);
      const afterProof=(evidence:RuntimeEvidence)=>{if(replace&&!swapped&&evidence.writerStopped===true){
        preserved=`${request.cwd}-preserved`;renameSync(request.cwd,preserved);cpSync(preserved,request.cwd,{recursive:true});swapped=true;
      }return evidence;};
      return {request:owned.request,starting:owned.starting,get current(){return owned.current;},
        fence:()=>owned.fence(),release:()=>owned.release(),trackService:process=>owned.trackService(process),
        async stop(deadline){return afterProof(await owned.stop(deadline));},close:()=>owned.close(),
        async inspect(){return afterProof(await owned.inspect());}};
    }
  };
  const f=await fixture({verificationRuntime:runtime});try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'verification-identity',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const manifestBytes=readFileSync(join(artifact.directory,'manifest.json'));
    const result=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});
    expect(result.candidate!.directoryIdentity).toBe(originalIdentity);
    expect(readFileSync(join(artifact.directory,'manifest.json'))).toEqual(manifestBytes);
    if(replace){
      expect(swapped).toBe(true);expect(result.phase).toBe('pending');expect(result.error).toBe('DELIVERY_CANDIDATE_PRESERVED');
      expect(identity(result.candidate!.cwd)).not.toBe(originalIdentity);expect(identity(preserved)).toBe(originalIdentity);
      expect(existsSync(preserved)).toBe(true);expect(readFileSync(join(result.candidate!.cwd,'code'))).toEqual(readFileSync(join(preserved,'code')));
      expect(result.branch).toBeUndefined();expect(f.tasks.require('t').state).not.toBe('done');
      await expect(f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'replaced-candidate',note:'reject replacement'})).rejects.toThrow();
    }else{expect(result.phase).toBe('verified');expect(identity(result.candidate!.cwd)).toBe(originalIdentity);}
  }finally{
    if(swapped){renameSync(candidateCwd,`${candidateCwd}-replacement-preserved`);renameSync(preserved,candidateCwd);}
    await f.close();
  }
});
