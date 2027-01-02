import { expect,test } from 'vitest';
import { NativeRuntimePlatform,type OwnedRuntime } from '@vane/agent-gateway';
import { fixture,binary } from './delivery-fixture.js';

test.skipIf(process.platform!=='win32')('W10 lost native start reply keeps an unknown candidate and Verify permit; even patch approval refuses until physical reconciliation',async()=>{
  const native=new NativeRuntimePlatform(binary);let hidden:OwnedRuntime|undefined;
  const f=await fixture({contract:'baseline_patch',verificationRuntime:{start:async request=>{hidden=await native.start(request);throw new Error('lost_start_reply');},reconcile:request=>native.reconcile(request),capabilities:()=>native.capabilities()}});
  try{
    await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'unknown-start',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    const result=await f.delivery.verify({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,command:process.execPath,args:['-e','process.exit(0)']});
    expect(result.phase).toBe('pending');expect(hidden,result.error).toBeDefined();expect(result.candidate?.evidence.writerStopped).toBe(false);
    await expect(f.delivery.approve({workspaceId:'w',identity:f.identity,manifestSha256:artifact.manifestSha256!,approvalRequestId:'unknown-candidate',note:'cannot bypass unknown candidate'})).rejects.toThrow('CONTRACT_PENDING');
    expect(f.resources.snapshot().some(resource=>resource.kind==='VerifySemaphore')).toBe(true);expect(f.tasks.require('t').state).not.toBe('done');
  }finally{if(hidden){hidden.fence();const evidence=await hidden.stop({graceMs:200,deadlineMs:5000});expect(evidence.writerStopped).toBe(true);await hidden.close();}await f.close();}
});
