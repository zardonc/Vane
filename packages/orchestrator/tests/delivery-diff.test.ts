import { writeFileSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect,test } from 'vitest';
import { fixture } from './delivery-fixture.js';

test.skipIf(process.platform!=='win32')('W10 freeze generates an applyable binary patch without invoking configured external diff drivers',async()=>{
  const f=await fixture({configure:(source,git)=>{git(source,'config','diff.external','false');}});
  try{writeFileSync(join(f.copy.cwd,'code'),'raw result');await f.stop();const artifact=await f.delivery.freeze({workspaceId:'w',artifactId:'raw',identity:f.identity,targetRef:'refs/heads/main',targetSha:f.sha});
    expect(artifact.phase).toBe('frozen');expect(readFileSync(join(artifact.directory,'baseline.patch'),'utf8')).toContain('+raw result');expect(f.git(f.source,'show',`${artifact.manifest!.resultSha}:code`)).toBe('raw result');
  }finally{await f.close();}
});
