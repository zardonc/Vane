import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { RuntimeStore, RunnerRegistry, DeliveryService, type ManagedTask, type WorkspaceRecord, type DeliveryRecord } from '@vane/orchestrator';
import { startDaemon } from './server.js';

test.skipIf(process.platform!=='win32')('C4/T03/W01/W10 public owned Task freezes, verifies, approves and restarts; Worker cannot authorize delivery',async()=>{
  const parent=resolve('target/issue-30/http-fixtures');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-')),source=join(root,'source'),dataDir=join(root,'data');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{windowsHide:true}).toString().trim();
  git('init','-b','main');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');git('config','core.autocrlf','false');
  writeFileSync(join(source,'code'),'baseline');writeFileSync(join(source,'.gitignore'),'.vane*/\n');git('add','.');git('commit','-m','baseline');const sha=git('rev-parse','HEAD'),index=readFileSync(join(source,'.git','index'));
  const provider=join(root,'provider.cjs');writeFileSync(provider,`const fs=require('fs'),readline=require('readline');const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{userAgent:'fixture'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'}}});
if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn'}}});fs.writeFileSync('code','owned delivery');fs.writeFileSync('binary',Buffer.from([0,255,128]));setTimeout(()=>send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}}),20);}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'interrupted'}}});}});`);
  const store=new RuntimeStore(join(dataDir,'workspace.db'));store.putProject({id:'p',name:'p',cwd:source});new RunnerRegistry(store).create({id:'r',name:'owned provider',driverType:'codex_app_server',command:[process.execPath,provider],maxConcurrency:1,contextPolicy:{contextWindowTokens:1000}});store.close();
  const nativeBinary=resolve(process.env.VANE_NATIVE_BINARY??'target/debug/vane-mcp.exe'),nativeBinarySha256=createHash('sha256').update(readFileSync(nativeBinary)).digest('hex');
  const approval=(command:string,args:readonly string[])=>({platform:process.platform,implementationVersion:'27dab329',nativeBinarySha256,evidenceId:'Windows-native-37-tests',controlledStart:true as const,ownership:true as const,physicalStop:true as const,approvalId:'automated-mechanism-only',command,args});
  const options={dataDir,nativeBinary,nativeImplementationVersion:'27dab329',workspaceRoots:[join(root,'.vane-wt')],
    authorizeCodeWrite:async(_task:ManagedTask,_copy:WorkspaceRecord,runner:{command:readonly string[]})=>approval(runner.command[0]!,runner.command.slice(1)),
    authorizeDeliveryVerification:async(request:{command:string;args:readonly string[]})=>request.command===process.execPath?approval(request.command,request.args):undefined};
  let daemon=await startDaemon(options);
  const approvalFailures:Array<{code:string;systemCode?:string;elapsedMs:number}>=[];
  const originalApprove=DeliveryService.prototype.approve;
  const approvalDiagnostic=vi.spyOn(DeliveryService.prototype,'approve').mockImplementation(async function(this:DeliveryService,request){
    const started=Date.now();
    try{return await originalApprove.call(this,request);}
    catch(error){
      if(request.approvalRequestId==='public-human-request'&&request.note==='automated approval mechanism; human T02/H4b unverified'){
        const code=error instanceof Error&&/^(?:[A-Z][A-Z0-9_]{0,95}|(?:cleanup|runtime|process|native|permission|git|artifact|candidate|workspace|delivery)_[a-z_]{1,48})$/.test(error.message)?error.message:'unclassified_error';
        const systemCode=error&&typeof error==='object'&&'code' in error?error.code:undefined;
        const failure={code,elapsedMs:Date.now()-started,...(typeof systemCode==='string'&&/^(ENOENT|EEXIST|EPERM|EACCES|EIO|ENOTDIR|ENOSPC|ENOTEMPTY|ETIMEDOUT|EBADF|EBUSY|EINVAL|ELOOP)$/.test(systemCode)?{systemCode}:{})};
        approvalFailures.push(failure);
        const diagnostics=process.env.VANE_TEST_CLEANUP_EVIDENCE_DIR;
        if(diagnostics)try{mkdirSync(diagnostics,{recursive:true});writeFileSync(join(diagnostics,`public-approval-${process.pid}-${Date.now()}.json`),JSON.stringify({label:'public-approval',phase:'after-daemon-restart',...failure},null,2),{mode:0o600});}catch{/* Evidence I/O preserves the original operation error. */}
      }
      throw error;
    }
  });
  const request=(path:string,body?:unknown,token=daemon.managementToken)=>fetch(daemon.origin+path,{headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
  const task=async(id:string)=>await(await request('/api/tasks/'+id)).json() as ManagedTask;
  try{
    const created=await(await request('/api/tasks',{projectId:'p',runnerId:'r',goal:'owned delivery',workspaceMode:'worktree'})).json() as ManagedTask;
    const prepared=await request('/api/workspaces',{taskId:created.id,workspaceId:'owned',operationId:'prepare',selectedCommit:sha,controlRoot:join(root,'.vane-wt')});expect(prepared.status).toBe(201);const copy=await prepared.json() as WorkspaceRecord;
    expect((await request(`/api/tasks/${created.id}/workspace`,{workspaceId:copy.id,cwd:copy.cwd,baselineSha:sha,writeBoundary:copy.cwd})).status).toBe(200);
    expect((await request(`/api/tasks/${created.id}/dispatch`,{})).status).toBe(200);
    let current=await task(created.id);await vi.waitFor(async()=>{current=await task(created.id);expect(current.resource.status).toBe('idle');expect(current.stopStatus).toBe('confirmed');},{timeout:15000,interval:30});
    expect(current.state).toBe('active');expect(current.inReview).toBe(true);const identity=current.dispatch!.identity;
    const worker=await(await request('/api/session-credentials',{projectId:'p',taskId:created.id,runId:identity.runId,workspaceId:copy.id,role:'Worker',accessMode:'read_only'})).json() as {token:string};
    for(const action of ['freeze','verify','approve','cleanup','recycle'])expect((await request(`/api/workspaces/owned/${action}`,{},worker.token)).status).toBe(403);
    const frozen=await request('/api/workspaces/owned/freeze',{artifactId:'public',identity,targetRef:'refs/heads/main',targetSha:sha});expect(frozen.status).toBe(200);const artifact=await frozen.json() as DeliveryRecord;
    const bound={identity,manifestSha256:artifact.manifestSha256};expect((await request('/api/workspaces/owned/verify',{...bound,command:'unapproved',args:[]})).status).toBe(409);
    const verified=await request('/api/workspaces/owned/verify',{...bound,command:process.execPath,args:['-e',"if(require('fs').readFileSync('code','utf8')!=='owned delivery')process.exit(9)"]});expect(verified.status).toBe(200);const result=await verified.json() as DeliveryRecord;expect(result.phase).toBe('verified');expect(result.candidate?.exitCode).toBe(0);
    expect((await request(`/api/tasks/${created.id}/review`,{identity,decision:'accept',note:'unbound'})).status).toBe(409);
    await daemon.close();daemon=await startDaemon(options);
    const approvalRequest={...bound,approvalRequestId:'public-human-request',note:'automated approval mechanism; human T02/H4b unverified'};
    expect((await request('/api/workspaces/owned/approve',{...bound,note:'missing required request ID'})).status).toBe(400);
    const approval=await request('/api/workspaces/owned/approve',approvalRequest);expect(approval.status,JSON.stringify({response:await approval.clone().text(),approvalFailures})).toBe(200);
    const approved=await approval.json() as DeliveryRecord;
    expect(await(await request('/api/workspaces/owned/approve',approvalRequest)).json()).toEqual(approved);
    expect((await request('/api/workspaces/owned/approve',{...approvalRequest,note:'changed reuse'})).status).toBe(409);
    expect((await task(created.id)).state).toBe('done');
    expect(readFileSync(join(source,'.git','index'))).toEqual(index);expect(git('rev-parse','HEAD')).toBe(sha);expect(git('rev-parse',`${result.branch}^`)).toBe(sha);
    writeFileSync(join(root,'evidence.json'),JSON.stringify({sha,identity,artifact,result,task:await task(created.id),nativeBinarySha256,indexBefore:index.toString('hex'),indexAfter:readFileSync(join(source,'.git','index')).toString('hex')},null,2));
    await daemon.close();daemon=await startDaemon(options);expect((await task(created.id)).state).toBe('done');
    expect((await(await request('/api/workspaces/owned')).json() as WorkspaceRecord).payload.delivery?.phase).toBe('approved');
    expect(await(await request('/api/workspaces/owned/approve',approvalRequest)).json()).toEqual(approved);
  }finally{try{await daemon.close();}finally{approvalDiagnostic.mockRestore();}}
});
