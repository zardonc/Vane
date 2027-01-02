import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, renameSync, symlinkSync, readdirSync, lstatSync, readlinkSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { expect, test } from 'vitest';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService } from '../src/workspace/service.js';
import { git as managedGit } from '../src/workspace/delivery-git.js';
import type { RuntimePlatformPort, RuntimeEvidence } from '@vane/agent-gateway';

function fixture(){
  // Expand Windows 8.3 temp aliases before deriving the expected physical paths.
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'vane-w28-'))),source=join(root,'source');mkdirSync(source);
  const git=(...args:string[])=>execFileSync('git',['-c','gc.auto=0','-c','maintenance.auto=0','-C',source,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-b','main');git('config','core.autocrlf','false');git('config','user.email','fixture@example.invalid');git('config','user.name','fixture');
  writeFileSync(join(source,'hello.txt'),'selected baseline\n');git('add','.');git('commit','-m','baseline');
  const sha=git('rev-parse','HEAD'),store=new RuntimeStore(join(root,'runtime.db'));
  store.putProject({id:'p',name:'project',cwd:source});store.putTask({id:'t',projectId:'p',kind:'general',cwd:source});
  const request={taskId:'t',workspaceId:'w1',operationId:'op1',sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'.vane-wt')};
  const locks={async acquire(){return {release:async()=>{},onLost:()=>{}};}};
  return {root,source,sha,store,request,git,locks,close(){this.store.close();rmSync(root,{recursive:true,force:true});}};
}

function treeSnapshot(root:string):string[]{
  if(!existsSync(root))return [];
  const entries:string[]=[];
  const visit=(path:string,relativePath:string)=>{
    const stat=lstatSync(path),kind=stat.isSymbolicLink()?'link':stat.isDirectory()?'directory':stat.isFile()?'file':'other';
    const value=kind==='link'?readlinkSync(path):kind==='file'?createHash('sha256').update(readFileSync(path)).digest('hex'):'';
    entries.push(`${relativePath}\t${kind}\t${value}`);
    if(stat.isDirectory())for(const name of readdirSync(path).sort())visit(join(path,name),relativePath?join(relativePath,name):name);
  };
  visit(root,'');return entries.sort();
}

function gitState(f:ReturnType<typeof fixture>){
  return {head:f.git('rev-parse','HEAD'),index:readFileSync(join(f.source,'.git','index')),refs:f.git('for-each-ref','--format=%(refname) %(objectname)'),config:readFileSync(join(f.source,'.git','config')),
    backlinks:treeSnapshot(join(f.source,'.git','worktrees')),gitTree:treeSnapshot(join(f.source,'.git'))};
}

test.each(['meta','reservations','workspaces','runtime'] as const)('W12 rejects a linked metadata destination before any metadata or host Git mutation (%s)',async destination=>{
  const f=fixture(),control=f.request.controlRoot,target=join(f.root,'unrelated-target');mkdirSync(target);writeFileSync(join(target,'sentinel'),'preserve');
  const meta=join(control,'.meta');mkdirSync(control);if(destination!=='meta')mkdirSync(meta);
  const linkPath=destination==='meta'?meta:join(meta,destination==='reservations'?'.reservations':destination);
  symlinkSync(destination==='meta'?join(f.source,'.git'):target,linkPath,process.platform==='win32'?'junction':'dir');
  const beforeTarget=treeSnapshot(target),beforeControl=treeSnapshot(control),beforeGit=gitState(f),service=new WorkspaceService(f.store,{locks:f.locks});
  try{
    await expect(service.prepare(f.request)).rejects.toThrow('WORKSPACE_LINK_UNSUPPORTED');
    expect(service.get('w1')).toBeUndefined();expect(treeSnapshot(target)).toEqual(beforeTarget);expect(treeSnapshot(control)).toEqual(beforeControl);
    const afterGit=gitState(f);expect(afterGit.head).toBe(beforeGit.head);expect(afterGit.index).toEqual(beforeGit.index);expect(afterGit.refs).toBe(beforeGit.refs);
    expect(afterGit.config).toEqual(beforeGit.config);expect(afterGit.backlinks).toEqual(beforeGit.backlinks);expect(afterGit.gitTree).toEqual(beforeGit.gitTree);
  }finally{await service.close();unlinkSync(linkPath);f.close();}
});

test.each(['absent','existing'] as const)('W01 ordinary %s metadata directories remain valid',async state=>{
  const f=fixture();if(state==='existing')for(const directory of ['.meta','.meta/.reservations','.meta/workspaces','.meta/runtime'])mkdirSync(join(f.request.controlRoot,directory),{recursive:true});
  const service=new WorkspaceService(f.store,{locks:f.locks});
  try{const workspace=await service.prepare(f.request);expect(workspace.phase).toBe('ready');expect(workspace.cwd).toBe(join(f.request.controlRoot,'w1'));}
  finally{await service.close();f.close();}
});

test('W12 a non-directory metadata destination fails before unrelated writes',async()=>{
  const f=fixture(),control=f.request.controlRoot;mkdirSync(control);writeFileSync(join(control,'.meta'),'preserve');
  const beforeControl=treeSnapshot(control),beforeGit=gitState(f),service=new WorkspaceService(f.store,{locks:f.locks});
  try{
    await expect(service.prepare(f.request)).rejects.toThrow('WORKSPACE_METADATA_INVALID');
    expect(treeSnapshot(control)).toEqual(beforeControl);const afterGit=gitState(f);
    expect(afterGit.head).toBe(beforeGit.head);expect(afterGit.index).toEqual(beforeGit.index);expect(afterGit.refs).toBe(beforeGit.refs);
    expect(afterGit.config).toEqual(beforeGit.config);expect(afterGit.gitTree).toEqual(beforeGit.gitTree);
  }finally{await service.close();f.close();}
});

test('W01 selected clean local commit creates a detached independent materialized workspace',async()=>{
  const f=fixture();try{
    const index=readFileSync(join(f.source,'.git','index'));
    const service=new WorkspaceService(f.store,{locks:f.locks});
    const workspace=await service.prepare(f.request);
    expect(workspace.phase).toBe('ready');expect(workspace.cwd).toBe(join(f.request.controlRoot,'w1'));
    expect(readFileSync(join(workspace.cwd,'hello.txt'),'utf8')).toBe('selected baseline\n');
    expect(readFileSync(join(f.source,'.git','index'))).toEqual(index);
    expect(f.git('for-each-ref','--format=%(refname)','refs/heads')).toBe('refs/heads/main');
    expect(f.git('rev-parse','refs/vane/baselines/op1')).toBe(f.sha);
    expect(f.git('rev-parse','refs/vane/runs/w1')).toBe(f.sha);
    writeFileSync(join(workspace.cwd,'hello.txt'),'isolated change\n');
    expect(readFileSync(join(f.source,'hello.txt'),'utf8')).toBe('selected baseline\n');
    await service.close();
  }finally{f.close();}
});

test.each(['WorkspaceService.prepare','shared managed Git helper'] as const)('%s disables an executable fsmonitor hook that writes a git metadata marker',async path=>{
  await fsmonitorWriteFixture(path,'git metadata marker');
});

test.each(['WorkspaceService.prepare','shared managed Git helper'] as const)('%s disables an executable fsmonitor hook that mutates tracked source',async path=>{
  await fsmonitorWriteFixture(path,'tracked source mutation');
});

async function fsmonitorWriteFixture(path:'WorkspaceService.prepare'|'shared managed Git helper',mutation:'git metadata marker'|'tracked source mutation'){
  const f=fixture(),hook=join(f.root,'fsmonitor-hook.cjs'),marker=join(f.source,'.git','fsmonitor-was-run'),sourceFile=join(f.source,'hello.txt');
  const mutationCode=mutation==='git metadata marker'
    ? `fs.writeFileSync(${JSON.stringify(marker)},'hook ran');`
    : `fs.writeFileSync(${JSON.stringify(sourceFile)},'hook changed tracked source\\n');`;
  writeFileSync(hook,`const fs=require('node:fs');${mutationCode}process.exit(1);`);
  f.git('config','core.fsmonitor',`"${process.execPath}" "${hook}"`);
  const beforeSource=readFileSync(sourceFile),beforeIndex=readFileSync(join(f.source,'.git','index')),
    beforeHeads=f.git('for-each-ref','--format=%(refname) %(objectname)','refs/heads'),beforeConfig=readFileSync(join(f.source,'.git','config')),
    service=new WorkspaceService(f.store,{locks:f.locks});
  try{
    if(path==='WorkspaceService.prepare')expect((await service.prepare(f.request)).phase).toBe('ready');
    else expect((await managedGit(f.source,['status','--porcelain=v1','-z','--untracked-files=all'])).length).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(sourceFile)).toEqual(beforeSource);
    expect(readFileSync(join(f.source,'.git','index'))).toEqual(beforeIndex);
    expect(f.git('for-each-ref','--format=%(refname) %(objectname)','refs/heads')).toBe(beforeHeads);
    expect(readFileSync(join(f.source,'.git','config'))).toEqual(beforeConfig);
  }finally{await service.close();f.close();}
}

test('W12 explicit workspace registration rejects ancestor links and accepts the registered canonical identity',async()=>{
  const f=fixture(),alias=join(f.root,'source-alias');
  symlinkSync(f.source,alias,process.platform==='win32'?'junction':'dir');
  const service=new WorkspaceService(f.store,{locks:f.locks});
  try{
    await expect(service.prepare({...f.request,sourceCwd:alias})).rejects.toThrow('WORKSPACE_LINK_UNSUPPORTED');
    expect(service.get('w1')).toBeUndefined();
    const index=readFileSync(join(f.source,'.git','index'));
    const workspace=await service.prepare(f.request);
    expect(workspace.phase).toBe('ready');expect(workspace.sourceCwd).toBe(f.source);
    expect(readFileSync(join(f.source,'.git','index'))).toEqual(index);
    expect(readFileSync(join(f.source,'hello.txt'),'utf8')).toBe('selected baseline\n');
  }finally{await service.close();f.close();}
});

test('W06 restart after durable intent completes the same operation without losing the first error',async()=>{
  const f=fixture();let service=new WorkspaceService(f.store,{locks:f.locks,checkpoint:async record=>{if(record.phase==='intent')throw new Error('fixture_crash_intent');}});
  try{
    await expect(service.prepare(f.request)).rejects.toThrow('fixture_crash_intent');await service.close();
    f.store.close();f.store=new RuntimeStore(join(f.root,'runtime.db'));
    service=new WorkspaceService(f.store,{locks:f.locks});
    const recovered=await service.reconcile('w1');
    expect(recovered.phase).toBe('ready');expect(recovered.lastOpId).toBe('op1');expect(recovered.ownerEpoch).toBe(2);
    expect(recovered.error).toBe('fixture_crash_intent');
    expect(readFileSync(join(recovered.cwd,'hello.txt'),'utf8')).toBe('selected baseline\n');
  }finally{await service.close();f.close();}
});

test('W12 successful Setup waits for verified physical stop and uses independent mutable paths',async()=>{
  const f=fixture(),setup={command:process.execPath,args:['fixture'],approvalId:'approved',evidenceId:'R10',implementationVersion:'exact-source',
    identity:{workspaceId:'w1',ownerIncarnation:'owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};
  let stopped=false,inspections=0;
  const evidence:RuntimeEvidence={type:'inspection',phase:'running',writerStopped:false,takeoverAllowed:false,exitCode:0};
  const runtime:RuntimePlatformPort={async capabilities(){return evidence;},async reconcile(){return {...evidence,writerStopped:true};},async start(request){
    expect(existsSync(request.env!.TEMP!)).toBe(true);expect(request.env!.VANE_WORKSPACE_DB).toBe(join(request.cwd,'.vane-data','workspace.db'));
    return {request,starting:evidence,current:evidence,fence(){},async release(){return evidence;},async inspect(){if(++inspections>1)throw new Error('fixture_poll_instead_of_stop');return evidence;},
      async trackService(){return evidence;},async stop(){stopped=true;return {...evidence,phase:'stopped',writerStopped:true};},async close(){}};
  }};
  const service=new WorkspaceService(f.store,{locks:f.locks,runtime,authorizeSetup:async()=>({...setup,platform:process.platform,controlledStart:true,ownership:true,physicalStop:true})});
  try{const workspace=await service.prepare({...f.request,setup});expect(stopped).toBe(true);expect(workspace.phase).toBe('ready');expect(workspace.setupStatus).toBe('succeeded');}
  finally{await service.close();f.close();}
});

test('W06 replaced ready directory is preserved and cannot remain dispatchable',async()=>{
  const f=fixture();let service=new WorkspaceService(f.store,{locks:f.locks});
  try{const workspace=await service.prepare(f.request);await service.close();renameSync(workspace.cwd,workspace.cwd+'.original');mkdirSync(workspace.cwd);
    writeFileSync(join(workspace.cwd,'foreign'),'retain');service=new WorkspaceService(f.store,{locks:f.locks});
    await expect(service.reconcile(workspace.id)).rejects.toThrow('WORKSPACE_DIRECTORY_REPLACED');
    expect(service.get(workspace.id)?.phase).toBe('preserved');expect(readFileSync(join(workspace.cwd,'foreign'),'utf8')).toBe('retain');
  }finally{await service.close();f.close();}
});

test.each(['occupied','registered','materialized'] as const)('W06 restart at %s reuses the same baseline and reservation without re-registering',async phase=>{
  const f=fixture();let service=new WorkspaceService(f.store,{locks:f.locks,checkpoint:async record=>{if(record.phase===phase)throw new Error(`fixture_crash_${phase}`);}});
  try{
    await expect(service.prepare(f.request)).rejects.toThrow(`fixture_crash_${phase}`);
    const before=service.get('w1')!;expect(before.phase).toBe(phase);if(phase==='occupied')expect(existsSync(before.cwd)).toBe(false);
    await service.close();f.store.close();f.store=new RuntimeStore(join(f.root,'runtime.db'));service=new WorkspaceService(f.store,{locks:f.locks});
    const recovered=await service.reconcile('w1');expect(recovered.phase).toBe('ready');expect(recovered.lastOpId).toBe('op1');
    expect(recovered.reservationPath).toBe(before.reservationPath);expect(recovered.baselineSha).toBe(f.sha);expect(recovered.error).toBe(`fixture_crash_${phase}`);
    expect(f.git('worktree','list','--porcelain').match(/detached/g)).toHaveLength(1);
  }finally{await service.close();f.close();}
});

test('W12 missing or wrong-platform Setup evidence leaves materialization prepared without executing',async()=>{
  const f=fixture(),setup={command:process.execPath,args:['-e',"require('fs').writeFileSync('must-not-exist','bad')"],approvalId:'a',evidenceId:'e',implementationVersion:'v',
    identity:{workspaceId:'w1',ownerIncarnation:'owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};
  const service=new WorkspaceService(f.store,{locks:f.locks,authorizeSetup:async()=>({...setup,platform:process.platform==='win32'?'darwin':'win32',controlledStart:true,ownership:true,physicalStop:true})});
  try{const record=await service.prepare({...f.request,setup});expect(record.phase).toBe('prepared');expect(record.setupStatus).toBe('pending');
    expect(readFileSync(join(record.cwd,'hello.txt'),'utf8')).toBe('selected baseline\n');expect(existsSync(join(record.cwd,'must-not-exist'))).toBe(false);
    await expect(service.prepare({...f.request,operationId:'new-op'})).rejects.toThrow('WORKSPACE_OPERATION_UNRESOLVED');
  }finally{await service.close();f.close();}
});

test('W06 preoccupied nonempty directory is retained without force or marker writes',async()=>{
  const f=fixture(),cwd=join(f.request.controlRoot,'w1');mkdirSync(cwd,{recursive:true});writeFileSync(join(cwd,'foreign'),'retain');
  const service=new WorkspaceService(f.store,{locks:f.locks});try{await expect(service.prepare(f.request)).rejects.toThrow('WORKSPACE_SIDECAR_MISSING');
    expect(readFileSync(join(cwd,'foreign'),'utf8')).toBe('retain');expect(existsSync(join(cwd,'.git'))).toBe(false);expect(service.get('w1')?.phase).not.toBe('ready');
  }finally{await service.close();f.close();}
});

test.each(['offline-root','missing-sidecar'] as const)('W06 %s never recreates or takes over the recorded entity',async failure=>{
  const f=fixture();let service=new WorkspaceService(f.store,{locks:f.locks});try{const record=await service.prepare(f.request);await service.close();
    if(failure==='offline-root')renameSync(record.controlRoot,record.controlRoot+'.offline');else rmSync(join(record.controlRoot,'.meta','workspaces',`${record.id}.json`));
    service=new WorkspaceService(f.store,{locks:f.locks});await expect(service.reconcile('w1')).rejects.toThrow();expect(service.get('w1')?.phase).toBe('preserved');
    if(failure==='offline-root')expect(existsSync(record.controlRoot)).toBe(false);else expect(existsSync(join(record.controlRoot,'.meta','workspaces',`${record.id}.json`))).toBe(false);
  }finally{await service.close();f.close();}
});

function snapshotTree(root:string):Record<string,string>{
  const entries:Record<string,string>={};
  function visit(directory:string,prefix:string){
    for(const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const key=prefix+entry.name,path=join(directory,entry.name);
      if(entry.isDirectory()){entries[key+'/']='directory';visit(path,key+'/');}
      else {expect(entry.isFile()).toBe(true);entries[key]=createHash('sha256').update(readFileSync(path)).digest('hex');}
    }
  }
  visit(root,'');return entries;
}
function retainControlRootEvidence(name:string,evidence:unknown){
  const directory=process.env.VANE_NS4_EVIDENCE_DIR;if(!directory)return;
  mkdirSync(directory,{recursive:true});writeFileSync(join(directory,`${name}.json`),JSON.stringify(evidence,null,2));
}

const rejectedControlRoots=['common-equal','common-descendant','source-equal','source-descendant','normalized',
  ...(process.platform==='win32'?['case-equivalent','native-equivalent']:[])] as const;
test.each(rejectedControlRoots)('NS4 external linked worktree rejects %s control root before any host mutation',async kind=>{
  const f=fixture(),external=join(f.root,'external'),commonDir=realpathSync.native(join(f.source,'.git'));
  f.git('worktree','add','--detach',external,f.sha);
  expect(f.git('-C',external,'status','--porcelain')).toBe('');
  const controlRoot=kind==='common-descendant'?join(commonDir,'must-not-create'):
    kind==='source-equal'?external:kind==='source-descendant'?join(external,'must-not-create'):
    kind==='normalized'?`${commonDir}${sep}..${sep}.git${sep}`:
    kind==='case-equivalent'?commonDir.toUpperCase():kind==='native-equivalent'?commonDir.replaceAll('\\','/'):commonDir;
  const before={host:snapshotTree(f.source),external:snapshotTree(external),refs:f.git('show-ref'),worktrees:f.git('worktree','list','--porcelain')};
  // The host snapshot includes config, refs, objects and both main/private indexes.
  expect(existsSync(join(commonDir,'.meta'))).toBe(false);expect(existsSync(join(external,'.meta'))).toBe(false);
  const service=new WorkspaceService(f.store,{locks:f.locks});
  try{
    await expect(service.prepare({...f.request,sourceCwd:external,controlRoot})).rejects.toThrow('WORKSPACE_ROOT_INSIDE_REPOSITORY');
    expect(service.get('w1')).toBeUndefined();
    expect(existsSync(join(commonDir,'.meta'))).toBe(false);expect(existsSync(join(external,'.meta'))).toBe(false);
    expect(snapshotTree(f.source)).toEqual(before.host);expect(snapshotTree(external)).toEqual(before.external);
    expect(f.git('show-ref')).toBe(before.refs);expect(f.git('worktree','list','--porcelain')).toBe(before.worktrees);
  }finally{
    retainControlRootEvidence(kind,{controlRoot,before,after:{host:snapshotTree(f.source),external:snapshotTree(external),
      refs:f.git('show-ref'),worktrees:f.git('worktree','list','--porcelain')},workspace:service.get('w1')??null});
    await service.close();f.close();
  }
});

test.each(['absent','existing'] as const)('W02 external linked worktree uses an %s external control root without host mutation',async kind=>{
  const f=fixture(),external=join(f.root,'external');f.git('worktree','add','--detach',external,f.sha);const refs=f.git('show-ref');
  const controlRoot=join(f.root,'source-control');if(kind==='existing')mkdirSync(controlRoot);
  const suppliedRoot=kind==='existing'&&process.platform==='win32'?controlRoot.toUpperCase().replaceAll('\\','/'):controlRoot;
  const before={host:snapshotTree(f.source),external:snapshotTree(external)};
  const service=new WorkspaceService(f.store,{locks:f.locks});try{const record=await service.prepare({...f.request,sourceCwd:external,controlRoot:suppliedRoot});
    expect(record.mode).toBe('read_only');expect(record.ownership).toBe('external');expect(record.cwd).toBe(external);expect(record.phase).toBe('preserved');
    expect(record.controlRoot).toBe(realpathSync.native(controlRoot));
    expect(JSON.parse(readFileSync(join(controlRoot,'.meta','workspaces','w1.json'),'utf8'))).toEqual(record);
    expect(snapshotTree(f.source)).toEqual(before.host);expect(snapshotTree(external)).toEqual(before.external);
    expect(f.git('show-ref')).toBe(refs);expect(f.git('worktree','list','--porcelain').match(/detached/g)).toHaveLength(1);
  }finally{await service.close();f.close();}
});

test.each(['dirty','filter','LFS','sparse'] as const)('W12 unsupported %s source explicitly downgrades without a ready workspace',async kind=>{
  const f=fixture();if(kind==='dirty')writeFileSync(join(f.source,'hello.txt'),'uncommitted');
  if(kind==='filter'){writeFileSync(join(f.source,'.gitattributes'),'*.txt filter=custom\n');f.git('add','.');f.git('commit','-m','filter');}
  if(kind==='LFS'){writeFileSync(join(f.source,'pointer'),'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 1\n');f.git('add','.');f.git('commit','-m','LFS');}
  if(kind==='sparse')f.git('config','core.sparseCheckout','true');
  const service=new WorkspaceService(f.store,{locks:f.locks});try{await expect(service.prepare({...f.request,selectedCommit:f.git('rev-parse','HEAD')})).rejects.toThrow(/WORKSPACE_DOWNGRADE_/);
    expect(service.get('w1')).toBeUndefined();expect(existsSync(join(f.request.controlRoot,'w1'))).toBe(false);
  }finally{await service.close();f.close();}
});

test('W12 Setup cannot make a ready workspace with mutable dependencies linked to the main repository',async()=>{
  const f=fixture(),setup={command:process.execPath,args:[],approvalId:'a',evidenceId:'e',implementationVersion:'v',
    identity:{workspaceId:'w1',ownerIncarnation:'owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};
  mkdirSync(join(f.source,'node_modules'));const evidence:RuntimeEvidence={type:'inspection',writerStopped:false,takeoverAllowed:false,exitCode:0};
  const runtime:RuntimePlatformPort={async capabilities(){return evidence;},async reconcile(){return {...evidence,writerStopped:true};},async start(request){
    symlinkSync(join(f.source,'node_modules'),join(request.cwd,'node_modules'),process.platform==='win32'?'junction':'dir');
    return {request,starting:evidence,current:evidence,fence(){},async release(){return evidence;},async inspect(){return evidence;},async trackService(){return evidence;},
      async stop(){return {...evidence,writerStopped:true};},async close(){}};
  }};
  const service=new WorkspaceService(f.store,{locks:f.locks,runtime,authorizeSetup:async()=>({...setup,platform:process.platform,controlledStart:true,ownership:true,physicalStop:true})});
  try{await expect(service.prepare({...f.request,setup})).rejects.toThrow('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');expect(service.get('w1')?.phase).toBe('preserved');}
  finally{await service.close();f.close();}
});

test('W12 active local attributes downgrade before Git can execute an unapproved clean filter',async()=>{
  const f=fixture();writeFileSync(join(f.source,'.git','info','attributes'),'hello.txt filter=unapproved\n');
  f.git('config','filter.unapproved.clean',`node -e "require('fs').writeFileSync('filter-executed','bad');process.stdin.pipe(process.stdout)"`);
  // Dirty the tracked file so Git cannot skip filter evaluation via stat-cache certainty.
  writeFileSync(join(f.source,'hello.txt'),'modified baseline\n');
  const service=new WorkspaceService(f.store,{locks:f.locks});
  try{await expect(service.prepare(f.request)).rejects.toThrow('WORKSPACE_DOWNGRADE_LFS_OR_FILTER');expect(existsSync(join(f.source,'filter-executed'))).toBe(false);}
  finally{await service.close();f.close();}
});

test('W06 unknown Setup after restart is preserved without repeating the authorized command',async()=>{
  const f=fixture(),setup={command:process.execPath,args:[],approvalId:'a',evidenceId:'e',implementationVersion:'v',
    identity:{workspaceId:'w1',ownerIncarnation:'owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};
  let starts=0;const evidence:RuntimeEvidence={type:'reconciliation',writerStopped:true,takeoverAllowed:false,phase:'unknown'};
  const runtime:RuntimePlatformPort={async capabilities(){return evidence;},async reconcile(){return evidence;},async start(){starts++;throw new Error('NATIVE_LAUNCH_FAILED');}};
  const options={locks:f.locks,runtime,authorizeSetup:async()=>({...setup,platform:process.platform,controlledStart:true as const,ownership:true as const,physicalStop:true as const})};
  let service=new WorkspaceService(f.store,options);
  try{await expect(service.prepare({...f.request,setup})).rejects.toThrow('NATIVE_LAUNCH_FAILED');await service.close();
    f.store.close();f.store=new RuntimeStore(join(f.root,'runtime.db'));service=new WorkspaceService(f.store,options);
    const record=await service.reconcile('w1');expect(record.phase).toBe('preserved');expect(record.setupStatus).toBe('unknown');expect(starts).toBe(1);
    expect(record.error).toBe('NATIVE_LAUNCH_FAILED');await service.reconcile('w1');expect(starts).toBe(1);
  }finally{await service.close();f.close();}
});

test('W01 a chosen older local commit preserves binary, rename and deletion semantics without switching source HEAD',async()=>{
  const f=fixture();writeFileSync(join(f.source,'binary.bin'),Buffer.from([0,255,1,128]));f.git('mv','hello.txt','renamed.txt');f.git('add','.');f.git('commit','-m','binary and rename');
  const selected=f.git('rev-parse','HEAD');f.git('rm','renamed.txt');f.git('commit','-m','later deletion');const head=f.git('rev-parse','HEAD');
  const service=new WorkspaceService(f.store,{locks:f.locks});try{const record=await service.prepare({...f.request,selectedCommit:selected});
    expect(record.baselineSha).toBe(selected);expect(record.baseHeadSha).toBe(head);expect(f.git('rev-parse','HEAD')).toBe(head);
    expect(readFileSync(join(record.cwd,'binary.bin'))).toEqual(Buffer.from([0,255,1,128]));expect(readFileSync(join(record.cwd,'renamed.txt'),'utf8')).toBe('selected baseline\n');
    expect(existsSync(join(record.cwd,'hello.txt'))).toBe(false);expect(existsSync(join(f.source,'renamed.txt'))).toBe(false);
  }finally{await service.close();f.close();}
});

test('W12 authorized ignored configuration is copied as independent bytes and main node_modules is never linked',async()=>{
  const f=fixture();writeFileSync(join(f.source,'.gitignore'),'.env.local\nnode_modules/\n');f.git('add','.');f.git('commit','-m','ignored configuration');
  writeFileSync(join(f.source,'.env.local'),'fixture-private-config');mkdirSync(join(f.source,'node_modules'));writeFileSync(join(f.source,'node_modules','mutable'),'main');
  const service=new WorkspaceService(f.store,{locks:f.locks});try{const record=await service.prepare({...f.request,selectedCommit:f.git('rev-parse','HEAD'),configuration:['.env.local']});
    expect(record.phase).toBe('ready');expect(readFileSync(join(record.cwd,'.env.local'),'utf8')).toBe('fixture-private-config');
    writeFileSync(join(record.cwd,'.env.local'),'workspace-only');expect(readFileSync(join(f.source,'.env.local'),'utf8')).toBe('fixture-private-config');
    expect(existsSync(join(record.cwd,'node_modules'))).toBe(false);
  }finally{await service.close();f.close();}
});

test('W12 service close fences an active Setup and waits for its current inspection before physical stop',async()=>{
  const f=fixture(),setup={command:process.execPath,args:[],approvalId:'a',evidenceId:'e',implementationVersion:'v',
    identity:{workspaceId:'w1',ownerIncarnation:'owner',runId:'setup',runEpoch:1,expectedTurnId:'setup',requirementRevision:1}};
  let observed!:()=>void,releaseInspection!:()=>void,inspecting=false;
  const inspectionStarted=new Promise<void>(resolve=>{observed=resolve;}),inspectionGate=new Promise<void>(resolve=>{releaseInspection=resolve;});
  const evidence:RuntimeEvidence={type:'inspection',writerStopped:false,takeoverAllowed:false,exitCode:0};
  const runtime:RuntimePlatformPort={async capabilities(){return evidence;},async reconcile(){return evidence;},async start(request){
    return {request,starting:evidence,current:evidence,fence(){},async release(){return evidence;},async inspect(){inspecting=true;observed();await inspectionGate;inspecting=false;return evidence;},
      async trackService(){return evidence;},async stop(){if(inspecting)throw new Error('NATIVE_OPERATION_ACTIVE');return {...evidence,writerStopped:true};},async close(){}};
  }};
  const service=new WorkspaceService(f.store,{locks:f.locks,runtime,authorizeSetup:async()=>({...setup,platform:process.platform,controlledStart:true,ownership:true,physicalStop:true})});
  const preparing=service.prepare({...f.request,setup});
  try{await inspectionStarted;const closing=service.close().then(()=>undefined,error=>error);releaseInspection();
    expect(await closing).toBeUndefined();expect((await preparing).phase).toBe('preserved');}
  finally{releaseInspection();await preparing;await service.close();f.close();}
});

test('W06 one unresolved workspace intent survives restart and rejects stale owners', () => {
  const root=mkdtempSync(join(tmpdir(),'vane-w28-'));
  let store=new RuntimeStore(join(root,'runtime.db'));
  try {
    store.putProject({id:'p',name:'project',cwd:root});
    store.putTask({id:'t',projectId:'p',kind:'general',cwd:root});
    const intent={id:'w',taskId:'t',mode:'worktree' as const,ownership:'managed' as const,sourceCwd:root,cwd:join(root,'w'),controlRoot:root,
      rootIdentity:'root',repoKey:'repo',commonDir:root,baseHeadSha:'a'.repeat(40),baselineSha:'a'.repeat(40),expectedHeadSha:'a'.repeat(40),
      lastOpId:'op',phase:'intent' as const,ownerEpoch:1,ownerIncarnation:'owner',reservationPath:join(root,'reservation'),setupStatus:'not_required' as const,
      payload:{selectedCommit:'a'.repeat(40)}};
    expect(store.beginWorkspace(intent)).toEqual(intent);
    expect(()=>store.beginWorkspace({...intent,lastOpId:'replacement'})).toThrow('WORKSPACE_OPERATION_UNRESOLVED');
    expect(store.casWorkspace({...intent,ownerEpoch:0}, {...intent,phase:'occupied'})).toBe(false);
    expect(store.casWorkspace(intent,{...intent,phase:'occupied'})).toBe(true);
    expect(store.casWorkspace(intent,{...intent,phase:'ready'})).toBe(false);
    store.close();store=new RuntimeStore(join(root,'runtime.db'));
    expect(store.getWorkspace('w')?.phase).toBe('occupied');
    expect(store.diagnostics().tables.filter(name=>name==='workspaces')).toHaveLength(1);
    expect(store.diagnostics().tables).not.toContain('operations');
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});
