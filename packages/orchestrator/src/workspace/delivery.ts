import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { sameExecutionIdentity, type OwnedRuntime, type ExecutionIdentity } from '@vane/agent-gateway';
import type { RuntimeStore } from '../store/runtime-store.js';
import type { ManagedTask } from '../tasks/task-service.js';
import type { ResourceCoordinator } from '../resources/coordinator.js';
import type { WorkspaceService } from './service.js';
import type { WorkspaceRecord } from './types.js';
import type { ApproveRequest, ArtifactFile, ArtifactManifest, CandidateReceipt, DeliveryOptions, DeliveryRecord, FreezeRequest, VerifyRequest } from './delivery-types.js';
import { assertObject, commitTreeSha, diskDigest, git, hash, noLinks, readBlobs, readTrees, stoppedProof, text, writeSynced } from './delivery-git.js';
import { coordinatedProtectedGitDigest, coordinatedProtectedGitDigests, protectedGitDigest } from './dispatch.js';

type TreeEntry={readonly path:string;readonly mode:string;readonly type:string;readonly objectSha:string;readonly size:number};

export function requirementsDigest(task:ManagedTask){return hash(JSON.stringify([task.goal,task.acceptance,task.requirementRevision,task.deliveryContract??'branch',task.cwd,task.workspace]));}
/** Durable delivery operations use the existing Workspace payload, native ownership and Task lifecycle. */
export class DeliveryService {
  private readonly active=new Set<string>();
  private readonly operations=new Set<Promise<unknown>>();
  private readonly runtimes=new Map<string,OwnedRuntime>();
  private readonly verifyPermits=new Map<string,{permit:Awaited<ReturnType<ResourceCoordinator['acquire']>>;ownerToken:string}>();
  private readonly starts=new Map<string,{recordPath:string;identity:ExecutionIdentity}>();
  constructor(private readonly store:RuntimeStore,private readonly workspaces:WorkspaceService,private readonly resources:ResourceCoordinator,private readonly options:DeliveryOptions){}
  get(workspaceId:string){return this.workspaces.get(workspaceId)?.payload.delivery;}
  private exclusive<T>(workspaceId:string,action:()=>Promise<T>):Promise<T>{
    if(this.active.has(workspaceId))return Promise.reject(new Error('DELIVERY_OPERATION_UNRESOLVED'));
    this.active.add(workspaceId);const operation=action().finally(()=>{this.active.delete(workspaceId);this.operations.delete(operation);});this.operations.add(operation);return operation;
  }
  private require(id:string){const record=this.workspaces.get(id);if(!record||record.ownership!=='managed'||record.mode!=='worktree')throw new Error('DELIVERY_MANAGED_WORKSPACE_REQUIRED');return record;}
  private task(record:WorkspaceRecord,identity:FreezeRequest['identity']){
    const task=this.store.getTask(record.taskId) as ManagedTask|undefined,run=this.store.getRun(identity.runId);
    if(!task||!run||run.taskId!==task.id||!sameExecutionIdentity(run.identity,identity)||!task.dispatch||!sameExecutionIdentity(task.dispatch.identity,identity)
      ||task.requirementRevision!==identity.requirementRevision||task.cwd!==record.cwd||task.workspace.confirmation?.baselineSha!==record.baselineSha
      ||task.workspace.confirmation.workspaceId!==record.id||task.workspace.confirmation.writeBoundary!==record.cwd)throw new Error('DELIVERY_STALE_IDENTITY');
    return task;
  }
  private async save(record:WorkspaceRecord,delivery:DeliveryRecord,phase:WorkspaceRecord['phase']=record.phase){return this.workspaces.saveDelivery(record,delivery,phase);}
  async freeze(request:FreezeRequest):Promise<DeliveryRecord>{
    return this.exclusive(request.workspaceId,()=>this.freezeOwned(request));
  }
  private async freezeOwned(request:FreezeRequest):Promise<DeliveryRecord>{
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(request.artifactId)||!/^refs\/heads\/[a-zA-Z0-9_./-]+$/.test(request.targetRef)||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(request.targetSha))throw new Error('DELIVERY_INVALID_TARGET');
    let record=this.require(request.workspaceId);await this.workspaces.assertStopped(record,request.identity);
    if(record.payload.delivery)throw new Error('DELIVERY_OPERATION_UNRESOLVED');
    const task=this.task(record,request.identity),requirements=requirementsDigest(task);
    if(task.resource.status!=='idle'||task.stopStatus!=='confirmed'||['done','canceled'].includes(task.state))throw new Error('DELIVERY_TASK_BLOCKED');
    await git(record.sourceCwd,['check-ref-format',request.targetRef]);
    if(await text(record.sourceCwd,['rev-parse',request.targetRef])!==request.targetSha)throw new Error('DELIVERY_TARGET_CHANGED');
    const directory=join(record.controlRoot,'.meta','artifacts',request.artifactId);
    let delivery:DeliveryRecord={artifactId:request.artifactId,operationId:randomUUID(),phase:'freezing',directory,identity:request.identity};
    try{
      await noLinks(directory);await mkdir(dirname(directory),{recursive:true});await mkdir(directory);
      record=await this.save(record,delivery);
      const before=await diskDigest(record.cwd),{fullDigest:protectedBefore,metadataDigest:protectedMetadataDigest}=await coordinatedProtectedGitDigests(this.workspaces,record,[],this.store);
      if(protectedBefore!==record.payload.execution?.protectedDigest)throw new Error('DELIVERY_PROTECTED_DRIFT');
      const [actualIndex,baselineRaw,untrackedRaw,indexStageRaw]=await Promise.all([
        text(record.cwd,['rev-parse','--git-path','index']),
        git(record.sourceCwd,['ls-tree','-r','-z',record.baselineSha]),
        git(record.cwd,['ls-files','--others','--exclude-standard','-z']),
        git(record.cwd,['ls-files','--stage','-z']),
      ]);
      await noLinks(resolve(record.cwd,actualIndex));if(!(await lstat(resolve(record.cwd,actualIndex))).isFile())throw new Error('DELIVERY_INDEX_UNVERIFIED');
      const indexBytes=hash(await readFile(resolve(record.cwd,actualIndex)));
      await this.options.checkpoint?.('intent',delivery);
      const baseline=baselineRaw.toString('utf8').split('\0').filter(Boolean);
      const entries=new Map(baseline.map(line=>{const split=line.indexOf('\t');return [line.slice(split+1),line.slice(0,split).split(' ')];}));
      const untracked=untrackedRaw.toString('utf8').split('\0').filter(Boolean);
      const stage=join(directory,'files');await mkdir(stage);
      const update: string[]=[];
      const indexModes=new Map(indexStageRaw.toString().split('\0').filter(Boolean).map(line=>{const split=line.indexOf('\t');return [line.slice(split+1),line.slice(0,split).split(' ')[0]!];}));
      const paths=[...new Set([...entries.keys(),...indexModes.keys(),...untracked])].sort();this.uniquePaths(paths);
      const candidates=paths.filter(path=>!path.split('/').some(part=>part==='.git'||part.startsWith('.vane'))&&!record.payload.configuration?.includes(path));
      const ignored=new Set<string>();
      if(candidates.length){
        try{
          const output=await git(record.cwd,['check-ignore','--no-index','-z','--stdin'],Buffer.from(candidates.join('\0')+'\0'));
          for(const item of output.toString('utf8').split('\0'))if(item)ignored.add(item);
        }catch(error){if((error as {code?:number}).code!==1)throw error;}
      }
      for(const path of candidates){
        if(ignored.has(path))continue;
        const source=join(record.cwd,path);await noLinks(source);let stat;
        try{stat=await lstat(source);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;update.push(`0 ${'0'.repeat(record.baselineSha.length)}\t${path}\0`);continue;}
        if(!stat.isFile()||stat.nlink!==1)throw new Error('DELIVERY_TYPE_UNVERIFIED');
        if(stat.size>64*1024*1024)throw new Error('DELIVERY_CAPACITY_EXCEEDED');
        const bytes=await readFile(source),destination=join(stage,path);await mkdir(dirname(destination),{recursive:true});await writeSynced(destination,bytes);
        const mode=process.platform==='win32'?(indexModes.get(path)??entries.get(path)?.[0]??'100644'):(stat.mode&0o111?'100755':'100644');
        if(mode!=='100644'&&mode!=='100755')throw new Error('DELIVERY_TYPE_UNVERIFIED');
        const object=await text(record.sourceCwd,['hash-object','-w','--stdin'],bytes);update.push(`${mode} ${object}\t${path}\0`);
      }
      await this.options.checkpoint?.('staged',delivery);
      const index=join(directory,'index');await git(record.sourceCwd,['read-tree',record.baselineSha],undefined,index);
      await git(record.sourceCwd,['update-index','-z','--index-info'],Buffer.from(update.join('')),index);
      const resultTree=await text(record.sourceCwd,['write-tree'],undefined,index),resultSha=await text(record.sourceCwd,['commit-tree',resultTree,'-p',record.baselineSha],Buffer.from(`Vane artifact ${request.artifactId}\n`));
      const treeEntries=await this.supportedTree(record.sourceCwd,resultTree);
      const files:ArtifactFile[]=[];
      await readBlobs(record.sourceCwd,treeEntries,(entry,bytes)=>{
        files.push({path:entry.path,mode:entry.mode,objectSha:entry.objectSha,sha256:hash(bytes),size:bytes.length});
      });
      const patch=await git(record.sourceCwd,['diff','--no-ext-diff','--no-textconv','--binary','--full-index',record.baselineSha,resultSha,'--']);await writeSynced(join(directory,'baseline.patch'),patch);
      await this.workspaces.assertStopped(record,request.identity);
      if(before!==await diskDigest(record.cwd)||indexBytes!==hash(await readFile(resolve(record.cwd,actualIndex)))||protectedBefore!==await coordinatedProtectedGitDigest(this.workspaces,record,[],false,this.store))throw new Error('DELIVERY_SOURCE_CHANGED');
      if(requirements!==requirementsDigest(this.task(record,request.identity)))throw new Error('DELIVERY_REQUIREMENTS_CHANGED');
      const manifest:ArtifactManifest={schema:1,artifactId:request.artifactId,workspaceId:record.id,taskId:task.id,identity:request.identity,baselineSha:record.baselineSha,resultTree,resultSha,targetRef:request.targetRef,targetSha:request.targetSha,
        targetFilesDigest:hash(await git(record.sourceCwd,['ls-tree','-r','-z',request.targetSha])),
        requirementRevision:task.requirementRevision,requirementsDigest:requirements,contract:task.deliveryContract??'branch',files,patchSha256:hash(patch),diskDigest:before,createdAt:Date.now()};
      const bytes=JSON.stringify(manifest);await writeSynced(join(directory,'manifest.json'),bytes);delivery={...delivery,manifest,manifestSha256:hash(bytes)};
      await this.options.checkpoint?.('before_pin',delivery);
      await this.workspaces.assertStopped(record,request.identity);
      if(before!==await diskDigest(record.cwd)||indexBytes!==hash(await readFile(resolve(record.cwd,actualIndex)))||protectedBefore!==await coordinatedProtectedGitDigest(this.workspaces,record,[],false,this.store))throw new Error('DELIVERY_SOURCE_CHANGED');
      await this.workspaces.withGitLock(record,async()=>{
        if(protectedMetadataDigest!==await protectedGitDigest(record,[],true,this.store)||request.targetSha!==await text(record.sourceCwd,['rev-parse',request.targetRef]))throw new Error('DELIVERY_TARGET_OR_PROTECTED_DRIFT');
        await git(record.sourceCwd,['update-ref','--no-deref','--stdin'],Buffer.from(`start\nverify ${request.targetRef} ${request.targetSha}\nverify refs/vane/baselines/${record.lastOpId} ${record.baselineSha}\nverify refs/vane/runs/${record.id} ${record.baselineSha}\ncreate refs/vane/artifacts/${request.artifactId} ${resultSha}\nprepare\ncommit\n`));
        // Readers bind managed refs to the ledger under this same short lock.
        delivery={...delivery,phase:'frozen',protectedDigest:protectedBefore,protectedMetadataDigest};await this.publish(record,delivery);
      });
      return delivery;
    }catch(error){delivery={...delivery,phase:'preserved',error:error instanceof Error?error.message:'DELIVERY_FREEZE_FAILED'};
      if(record.payload.delivery)await this.save(record,delivery,'preserved');throw error;
    }
  }
  private declared(delivery:DeliveryRecord){return [`refs/vane/artifacts/${delivery.artifactId}`,`refs/vane/candidates/${delivery.artifactId}`,...(delivery.branch?[delivery.branch]:[])];}
  private uniquePaths(paths:readonly string[]){
    const keys=paths.map(path=>process.platform==='win32'?path.normalize('NFC').toLowerCase():path.normalize('NFC'));
    if(new Set(keys).size!==keys.length)throw new Error('DELIVERY_PATH_COLLISION');
  }
  private async directRef(record:WorkspaceRecord,ref:string){
    await noLinks(join(record.commonDir,ref));try{await git(record.sourceCwd,['symbolic-ref','--quiet',ref]);throw new Error('DELIVERY_REF_NOT_DIRECT');}
    catch(error){if((error as {code?:number}).code!==1)throw error;}
  }
  private async resolveDirectRef(record:WorkspaceRecord,ref:string,missingError:string):Promise<string>{
    await noLinks(join(record.commonDir,ref));
    const lines=(await git(record.sourceCwd,['for-each-ref','--format=%(refname):%(objectname):%(symref)',ref])).toString('utf8').split('\n').filter(Boolean);
    const matches=lines.filter(line=>line.startsWith(ref+':'));
    if(!matches.length){
      try{await git(record.sourceCwd,['symbolic-ref','--quiet',ref]);throw new Error('DELIVERY_REF_NOT_DIRECT');}
      catch(error){if((error as {code?:number}).code!==1)throw error;}
      throw new Error(missingError);
    }
    const [,sha,symbolic]=matches[0]!.split(':');
    if(matches.length!==1||symbolic)throw new Error('DELIVERY_REF_NOT_DIRECT');
    if(!sha||!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha))throw new Error(missingError);
    return sha;
  }
  private async supportedTree(source:string,tree:string):Promise<TreeEntry[]>{
    const {entries}=await this.treeObjectsWithSizes(source,tree);
    if(entries.some(entry=>entry.type!=='blob'||(entry.mode!=='100644'&&entry.mode!=='100755')||!Number.isSafeInteger(entry.size)||entry.size<0))throw new Error('DELIVERY_TYPE_UNVERIFIED');
    const paths=entries.map(entry=>entry.path);
    this.uniquePaths(paths);
    for(let offset=0;offset<paths.length;offset+=100){
      const attributes=(await git(source,['check-attr',`--source=${tree}`,'-z','--all','--',...paths.slice(offset,offset+100)])).toString().split('\0');
      for(let index=0;index+2<attributes.length;index+=3)if(['filter','working-tree-encoding'].includes(attributes[index+1]!)&&!['unset','unspecified'].includes(attributes[index+2]!))throw new Error('DELIVERY_FILTER_UNVERIFIED');
    }
    return entries;
  }
  private async treeObjectsWithSizes(source:string,tree:string):Promise<{listing:string;entries:TreeEntry[]}>{
    const raw=(await git(source,['ls-tree','-r','-t','-l','-z',tree])).toString('utf8');
    const trees=[tree],lines:string[]=[],entries:TreeEntry[]=[];
    for(const line of raw.split('\0').filter(Boolean)){
      const split=line.indexOf('\t'),path=line.slice(split+1),metadata=line.slice(0,split).trim().split(/\s+/);
      const [mode,type,objectSha,sizeText]=metadata;
      if(split<0||!mode||!type||!objectSha||sizeText===undefined)throw new Error('DELIVERY_ARTIFACT_TAMPERED');
      if(type==='tree')trees.push(objectSha);
      else{
        const size=sizeText==='-'?-1:Number(sizeText);
        if(sizeText!=='-'&&(!/^(?:0|[1-9][0-9]*)$/.test(sizeText)||!Number.isSafeInteger(size)||size<0))throw new Error('DELIVERY_ARTIFACT_TAMPERED');
        lines.push(`${mode} ${type} ${objectSha}\t${path}`);
        entries.push({path,mode,type,objectSha,size});
      }
    }
    await readTrees(source,trees);
    return {listing:lines.length?lines.join('\0')+'\0':'',entries};
  }
  private async treeObjects(source:string,tree:string){
    return (await this.treeObjectsWithSizes(source,tree)).listing;
  }
  private async metadata(record:WorkspaceRecord,delivery:DeliveryRecord){
    if(delivery.protectedMetadataDigest!==await protectedGitDigest(record,this.declared(delivery),true,this.store))throw new Error('DELIVERY_PROTECTED_DRIFT');
    if(await this.resolveDirectRef(record,`refs/vane/artifacts/${delivery.artifactId}`,'DELIVERY_ARTIFACT_UNREACHABLE')!==delivery.manifest!.resultSha)throw new Error('DELIVERY_ARTIFACT_UNREACHABLE');
  }
  private async verifyArtifact(record:WorkspaceRecord,expected:string,gitLocked=false):Promise<DeliveryRecord>{
    const delivery=record.payload.delivery,manifest=delivery?.manifest;
    if(!delivery||!manifest||delivery.manifestSha256!==expected)throw new Error('DELIVERY_STALE_MANIFEST');
    await noLinks(delivery.directory);
    if(hash(await readFile(join(delivery.directory,'manifest.json')))!==expected||hash(JSON.stringify(manifest))!==expected
      ||hash(await readFile(join(delivery.directory,'baseline.patch')))!==manifest.patchSha256)throw new Error('DELIVERY_ARTIFACT_TAMPERED');
    const task=this.task(record,delivery.identity);
    if(requirementsDigest(task)!==manifest.requirementsDigest)throw new Error('DELIVERY_REQUIREMENTS_CHANGED');
    if(await this.resolveDirectRef(record,`refs/vane/artifacts/${delivery.artifactId}`,'DELIVERY_ARTIFACT_UNREACHABLE')!==manifest.resultSha)throw new Error('DELIVERY_ARTIFACT_UNREACHABLE');
    try{
    const commit=await git(record.sourceCwd,['cat-file','commit',manifest.resultSha]);assertObject('commit',commit,manifest.resultSha);
    if(commitTreeSha(commit)!==manifest.resultTree)throw new Error('DELIVERY_ARTIFACT_TAMPERED');
    const entries=await this.treeObjects(record.sourceCwd,manifest.resultTree);
    const expectedEntries=manifest.files.map(file=>`${file.mode} blob ${file.objectSha}\t${file.path}\0`).join('');
    if(entries!==expectedEntries)throw new Error('DELIVERY_ARTIFACT_TAMPERED');
    await readBlobs(record.sourceCwd,manifest.files,(file,bytes)=>{assertObject('blob',bytes,file.objectSha);if(hash(bytes)!==file.sha256||bytes.length!==file.size)throw new Error('DELIVERY_ARTIFACT_TAMPERED');});
    }catch(error){throw new Error('DELIVERY_ARTIFACT_TAMPERED',{cause:error});}
    // Recycle already owns the non-reentrant lock; all other callers capture under it.
    const protectedDigest=gitLocked?await protectedGitDigest(record,this.declared(delivery),false,this.store):
      await coordinatedProtectedGitDigest(this.workspaces,record,this.declared(delivery),false,this.store);
    if(delivery.protectedDigest!==protectedDigest)throw new Error('DELIVERY_PROTECTED_DRIFT');
    return delivery;
  }
  private async publish(record:WorkspaceRecord,delivery:DeliveryRecord){
    const task=this.task(record,delivery.identity);
    if(delivery.manifest&&requirementsDigest(task)!==delivery.manifest.requirementsDigest)throw new Error('DELIVERY_REQUIREMENTS_CHANGED');
    const receipt={kind:'artifact_delivery',artifactId:delivery.artifactId,manifestSha256:delivery.manifestSha256,baselineSha:delivery.manifest?.baselineSha,resultSha:delivery.manifest?.resultSha,
      targetSha:delivery.manifest?.targetSha,patchPath:join(delivery.directory,'baseline.patch'),manifestPath:join(delivery.directory,'manifest.json'),phase:delivery.phase,branch:delivery.branch,
      exitCode:delivery.candidate?.exitCode??null,command:delivery.candidate?.command,identity:delivery.identity};
    const next:ManagedTask={...task,state:'active',inReview:true,handoff:{...task.handoff,verified:[...task.handoff.verified,receipt],unresolved:[...task.handoff.unresolved.filter(note=>!note.startsWith(`Artifact ${delivery.artifactId}:`)),
      `Artifact ${delivery.artifactId}: ${delivery.phase==='verified'?'Delivery version awaits explicit approval.':'Frozen baseline patch awaits the declared delivery contract and verification.'}`]}};
    return this.workspaces.saveDeliveryTask(record,delivery,task,next);
  }
  private async candidateBytes(cwd:string,tree:string,source:string){
    await noLinks(cwd);
    const [{entries},others]=await Promise.all([
      this.treeObjectsWithSizes(source,tree),
      git(cwd,['ls-files','--others','--exclude-standard','-z']),
    ]);
    if(entries.some(entry=>entry.type!=='blob'||!Number.isSafeInteger(entry.size)||entry.size<0))throw new Error('DELIVERY_CANDIDATE_CHANGED');
    const expected=new Array<Buffer>(entries.length);
    await readBlobs(source,entries.map((entry,index)=>({objectSha:entry.objectSha,size:entry.size,index})),(file,bytes)=>{expected[file.index]=bytes;});
    for(let index=0;index<entries.length;index++){
      const entry=entries[index]!,file=join(cwd,entry.path);await noLinks(file);const stat=await lstat(file);
      if(!stat.isFile()||stat.nlink!==1||!Buffer.from(await readFile(file)).equals(expected[index]!)||(process.platform!=='win32'&&(stat.mode&0o111?'100755':'100644')!==entry.mode))throw new Error('DELIVERY_CANDIDATE_CHANGED');
    }
    if(others.length)throw new Error('DELIVERY_CANDIDATE_CHANGED');
  }
  private async candidateEntity(record:WorkspaceRecord,candidate:CandidateReceipt){
    await noLinks(join(candidate.cwd,'.git'));const marker=join(candidate.cwd,'.git');if(!(await lstat(marker)).isFile())throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    let revOut:string;
    try{revOut=await text(candidate.cwd,['rev-parse','--git-common-dir','--git-dir','HEAD','--symbolic-full-name','HEAD']);}
    catch(error){
      try{await git(candidate.cwd,['symbolic-ref','--quiet','HEAD']);throw new Error('DELIVERY_CANDIDATE_USER_BRANCH',{cause:error});}
      catch(inner){if((inner as {code?:number}).code!==1)throw inner;}
      throw error;
    }
    const lines=revOut.split(/\r?\n/);
    if(lines.length!==4)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    const [rawCommon,rawGitDir,headSha,symbolicHead]=lines;
    if(await realpath(resolve(candidate.cwd,rawCommon!.trim()))!==record.commonDir)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    const gitPath=resolve(candidate.cwd,rawGitDir!.trim());await noLinks(gitPath);
    const gitDir=await realpath(gitPath);await noLinks(join(gitDir,'gitdir'));
    if(await realpath((await readFile(join(gitDir,'gitdir'),'utf8')).trim())!==await realpath(marker)||headSha!.trim()!==candidate.commitSha)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    if(symbolicHead!.trim()!=='HEAD')throw new Error('DELIVERY_CANDIDATE_USER_BRANCH');
  }
  private async candidateDirectory(cwd:string,expected?:string){
    await noLinks(cwd);const physical=await lstat(cwd,{bigint:true});
    const identity=`${physical.dev}:${physical.ino}:${physical.birthtimeNs}`;
    if(!physical.isDirectory()||(expected!==undefined&&identity!==expected))throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    return identity;
  }
  async verify(request:VerifyRequest):Promise<DeliveryRecord>{
    return this.exclusive(request.workspaceId,()=>this.verifyOwned(request));
  }
  private async verifyOwned(request:VerifyRequest):Promise<DeliveryRecord>{
    let record=this.require(request.workspaceId);await this.workspaces.assertStopped(record,request.identity);
    let delivery=await this.verifyArtifact(record,request.manifestSha256);const manifest=delivery.manifest!;
    if(!sameExecutionIdentity(delivery.identity,request.identity)||delivery.phase!=='frozen')throw new Error('DELIVERY_OPERATION_UNRESOLVED');
    if(!await this.options.authorizeVerification?.(request,manifest))throw new Error('DELIVERY_VERIFICATION_APPROVAL_REQUIRED');
    const ownerToken=delivery.operationId;
    let permit:Awaited<ReturnType<ResourceCoordinator['acquire']>>|undefined;
    try{
      delivery={...delivery,phase:'verifying'};record=await this.save(record,delivery);
      if(manifest.targetSha!==await text(record.sourceCwd,['rev-parse',manifest.targetRef]))throw new Error('DELIVERY_TARGET_CHANGED');
      const targetCommit=await git(record.sourceCwd,['cat-file','commit',manifest.targetSha]);
      assertObject('commit',targetCommit,manifest.targetSha);
      await this.treeObjectsWithSizes(record.sourceCwd,commitTreeSha(targetCommit));
      const index=join(delivery.directory,'candidate.index');await git(record.sourceCwd,['read-tree',manifest.targetSha],undefined,index);
      const patch=await readFile(join(delivery.directory,'baseline.patch'));
      if(patch.length)await git(record.sourceCwd,['apply','--cached','--binary','--whitespace=nowarn','-'],patch,index);
      const treeSha=await text(record.sourceCwd,['write-tree'],undefined,index),commitSha=await text(record.sourceCwd,['commit-tree',treeSha,'-p',manifest.targetSha],Buffer.from(`Vane delivery ${delivery.artifactId}\n`));
      if(manifest.targetSha===manifest.baselineSha&&treeSha!==manifest.resultTree)throw new Error('DELIVERY_REPLAY_RESULT_MISMATCH');
      await this.supportedTree(record.sourceCwd,treeSha);
      const cwd=join(delivery.directory,'candidate');
      await this.verifyArtifact(record,request.manifestSha256);
      await this.workspaces.withGitLock(record,async()=>{
        await this.metadata(record,delivery);
        await git(record.sourceCwd,['update-ref','--no-deref','--stdin'],Buffer.from(`create refs/vane/candidates/${delivery.artifactId} ${commitSha}\n`));
        await git(record.sourceCwd,['worktree','add','--detach','--no-checkout',cwd,commitSha]);
        // Publish only registration and exact pin identity here. Materialization,
        // VerifySemaphore waiting and verification stay outside the Git lock.
        delivery={...delivery,candidate:{cwd,targetSha:manifest.targetSha,treeSha,commitSha,command:request.command,args:request.args,exitCode:null,
          evidence:{type:'starting',writerStopped:false,takeoverAllowed:false},directoryIdentity:await this.candidateDirectory(cwd)}};
        record=await this.save(record,delivery);
      });
      await git(cwd,['-c','core.autocrlf=false','read-tree','--reset',commitSha]);await git(cwd,['-c','core.autocrlf=false','checkout-index','--all','--force']);
      await this.candidateBytes(cwd,treeSha,record.sourceCwd);
      permit=await this.resources.acquire({kind:'VerifySemaphore',key:'delivery',ownerToken,deadline:Date.now()+30000});
      this.verifyPermits.set(record.id,{permit,ownerToken});
      for(const name of ['.vane-tmp','.vane-cache','.vane-build','.vane-data'])await mkdir(join(cwd,name),{recursive:true});
      const identity={...request.identity,runId:`verify-${delivery.operationId}`,expectedTurnId:`verify-${delivery.artifactId}`};
      const recordPath=join(record.controlRoot,'.meta','runtime',`${identity.runId}.json`),directoryIdentity=await this.candidateDirectory(cwd,delivery.candidate!.directoryIdentity);
      delivery={...delivery,candidate:{cwd,targetSha:manifest.targetSha,treeSha,commitSha,command:request.command,args:request.args,exitCode:null,
        evidence:{type:'starting',writerStopped:false,takeoverAllowed:false},diskDigest:await diskDigest(cwd),directoryIdentity}};
      record=await this.save(record,delivery);this.starts.set(record.id,{recordPath,identity});
      const runtime=await this.options.runtime.start({operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:identity,
        recordPath,command:request.command,args:request.args,cwd,mode:'cooperative',purpose:'engineering',
        outputPath:join(delivery.directory,'verification.log'),discoveryRoots:[record.controlRoot],cliTemporaryPaths:[join(cwd,'.vane-tmp')],
        env:{TMPDIR:join(cwd,'.vane-tmp'),TEMP:join(cwd,'.vane-tmp'),TMP:join(cwd,'.vane-tmp'),npm_config_cache:join(cwd,'.vane-cache'),XDG_CACHE_HOME:join(cwd,'.vane-cache'),CARGO_TARGET_DIR:join(cwd,'.vane-build'),VANE_WORKSPACE_DB:join(cwd,'.vane-data','workspace.db')}});
      this.runtimes.set(record.id,runtime);await runtime.release();let evidence=await runtime.inspect(),exitCode=evidence.exitCode;const deadline=Date.now()+30000;
      while(evidence.writerStopped!==true){
        if(typeof exitCode==='number'||Date.now()>=deadline){runtime.fence();evidence=await runtime.stop({graceMs:200,deadlineMs:5000});break;}
        await new Promise<void>(done=>setTimeout(done,20));evidence=await runtime.inspect();exitCode=evidence.exitCode;
      }
      await this.candidateDirectory(cwd,directoryIdentity);
      const candidate:CandidateReceipt={cwd,targetSha:manifest.targetSha,treeSha,commitSha,command:request.command,args:request.args,exitCode:typeof exitCode==='number'?exitCode:null,evidence,
        diskDigest:await diskDigest(cwd),directoryIdentity};
      await this.candidateDirectory(cwd,directoryIdentity);
      delivery={...delivery,candidate};
      if(evidence.writerStopped!==true)throw new Error('DELIVERY_VERIFICATION_STOP_UNKNOWN');
      await runtime.close();this.runtimes.delete(record.id);this.starts.delete(record.id);this.releaseVerify(record.id);permit=undefined;
      if(exitCode!==0)throw new Error('DELIVERY_CANDIDATE_VALIDATION_FAILED');
      await this.candidateBytes(cwd,treeSha,record.sourceCwd);await this.workspaces.assertStopped(record,request.identity);
      await this.verifyArtifact(record,request.manifestSha256);
      await this.options.checkpoint?.('before_branch',delivery);
      await this.candidateBytes(cwd,treeSha,record.sourceCwd);
      await this.verifyArtifact(record,request.manifestSha256);
      await this.candidateDirectory(cwd,directoryIdentity);
      assertObject('commit',await git(record.sourceCwd,['cat-file','commit',commitSha]),commitSha);await this.directRef(record,`refs/vane/candidates/${delivery.artifactId}`);
      const branch=`refs/heads/vane/${record.taskId.replace(/[^a-zA-Z0-9_-]/g,'-').slice(0,48)}-${delivery.artifactId}`;
      await this.workspaces.withGitLock(record,async()=>{
        await this.metadata(record,delivery);
        if(await text(record.sourceCwd,['rev-parse',manifest.targetRef])!==manifest.targetSha)throw new Error('DELIVERY_TARGET_CHANGED');
        await git(record.sourceCwd,['update-ref','--no-deref','--stdin'],Buffer.from(`start\nverify ${manifest.targetRef} ${manifest.targetSha}\nverify refs/vane/artifacts/${delivery.artifactId} ${manifest.resultSha}\nverify refs/vane/candidates/${delivery.artifactId} ${commitSha}\ncreate ${branch} ${commitSha}\nprepare\ncommit\n`));
        delivery={...delivery,branch,phase:'verified'};await this.publish(record,delivery);
      });
      return delivery;
    }catch(error){
      const runtime=this.runtimes.get(record.id);if(runtime){runtime.fence();try{const evidence=await runtime.stop({graceMs:200,deadlineMs:5000});if(evidence.writerStopped===true){await runtime.close();this.runtimes.delete(record.id);this.starts.delete(record.id);}}catch{/* Unknown ownership retains reservation and Verify permit. */}}
      delivery={...delivery,phase:'pending',error:error instanceof Error?error.message:'DELIVERY_VERIFICATION_FAILED'};
      await this.publish(record,delivery);return delivery;
    }finally{if(!this.runtimes.has(record.id)&&!this.starts.has(record.id))this.releaseVerify(record.id);}
  }
  async approve(request:ApproveRequest):Promise<DeliveryRecord>{
    return this.exclusive(request.workspaceId,()=>this.approveOwned(request));
  }
  private async approveOwned(request:ApproveRequest):Promise<DeliveryRecord>{
    if(!request.approvalRequestId?.trim())throw new Error('DELIVERY_APPROVAL_REQUEST_REQUIRED');
    const approvalId=`delivery-approval:${request.approvalRequestId}`,saved=this.store.getAttentionItem(approvalId);
    if(saved){
      const result=saved.data.result as unknown as DeliveryRecord,approval=result?.approval;
      if(saved.data.kind!=='delivery_approval'||saved.data.workspaceId!==request.workspaceId||!approval
        ||approval.approvalRequestId!==request.approvalRequestId||approval.manifestSha256!==request.manifestSha256
        ||!sameExecutionIdentity(approval.identity,request.identity)||approval.note!==request.note)throw new Error('DELIVERY_APPROVAL_ID_REUSED');
      await this.workspaces.reconcile(request.workspaceId);
      return result;
    }
    const record=this.require(request.workspaceId);await this.workspaces.assertStopped(record,request.identity);
    const delivery=await this.verifyArtifact(record,request.manifestSha256),manifest=delivery.manifest!;
    if(!sameExecutionIdentity(request.identity,delivery.identity)||!request.note.trim())throw new Error('DELIVERY_STALE_IDENTITY');
    if(delivery.phase!=='verified'&&!(manifest.contract==='baseline_patch'&&delivery.phase==='pending'&&!this.runtimes.has(record.id)&&(!delivery.candidate||delivery.candidate.evidence.writerStopped===true)))throw new Error('DELIVERY_CONTRACT_PENDING');
    if(delivery.phase==='verified'){
      if(!delivery.branch||delivery.candidate?.exitCode!==0||delivery.candidate.evidence.writerStopped!==true)throw new Error('DELIVERY_CANDIDATE_CHANGED');
      const candidate=delivery.candidate;
      if(await this.resolveDirectRef(record,delivery.branch,'DELIVERY_CANDIDATE_CHANGED')!==candidate.commitSha
        ||await this.resolveDirectRef(record,`refs/vane/candidates/${delivery.artifactId}`,'DELIVERY_CANDIDATE_CHANGED')!==candidate.commitSha
        ||await text(record.sourceCwd,['rev-parse',manifest.targetRef])!==manifest.targetSha)throw new Error('DELIVERY_CANDIDATE_CHANGED');
      const commitBytes=await git(record.sourceCwd,['cat-file','commit',candidate.commitSha]);
      assertObject('commit',commitBytes,candidate.commitSha);
      if(commitTreeSha(commitBytes)!==candidate.treeSha)throw new Error('DELIVERY_CANDIDATE_CHANGED');
      await this.candidateEntity(record,candidate);await this.candidateBytes(candidate.cwd,candidate.treeSha,record.sourceCwd);
      const physical=await lstat(candidate.cwd,{bigint:true});
      if(candidate.directoryIdentity!==`${physical.dev}:${physical.ino}:${physical.birthtimeNs}`||candidate.diskDigest!==await diskDigest(candidate.cwd))throw new Error('DELIVERY_CANDIDATE_CHANGED');
      const identity={...delivery.identity,runId:`verify-${delivery.operationId}`,expectedTurnId:`verify-${delivery.artifactId}`};
      await stoppedProof(this.options.runtime,join(record.controlRoot,'.meta','runtime',`${identity.runId}.json`),identity);
    }
    const task=this.task(record,request.identity);if(task.resource.status!=='idle'||task.stopStatus!=='confirmed')throw new Error('DELIVERY_TASK_BLOCKED');
    const targetFilesDigest=hash(await git(record.sourceCwd,['ls-tree','-r','-z',manifest.targetSha]));
    if(await text(record.sourceCwd,['rev-parse',manifest.targetRef])!==manifest.targetSha
      ||manifest.targetFilesDigest!==undefined&&targetFilesDigest!==manifest.targetFilesDigest)throw new Error('DELIVERY_TARGET_CHANGED');
    const approved:DeliveryRecord={...delivery,phase:'approved',approval:{approvalRequestId:request.approvalRequestId,artifactId:delivery.artifactId,
      targetSha:manifest.targetSha,targetFilesDigest,identity:request.identity,manifestSha256:request.manifestSha256,note:request.note}};
    await this.workspaces.saveDeliveryTask(record,approved,task,{...task,state:'done',inReview:false,handoff:{...task.handoff,
      verified:[...task.handoff.verified,{kind:'artifact_delivery_approval',artifactId:delivery.artifactId,manifestSha256:request.manifestSha256,identity:request.identity,note:request.note,
        approvalRequestId:request.approvalRequestId,targetSha:manifest.targetSha,targetFilesDigest,
        contract:manifest.contract,branch:delivery.branch,exitCode:delivery.candidate?.exitCode??null}],unresolved:task.handoff.unresolved.filter(note=>!note.startsWith(`Artifact ${delivery.artifactId}:`))}},
      {id:approvalId,taskId:task.id,data:{kind:'delivery_approval',workspaceId:record.id,result:approved}});
    this.store.putAttentionItem({id:`delivery:${delivery.operationId}`,taskId:task.id,data:{kind:'delivery_approval',...approved.approval}});return approved;
  }
  async markCleanup(workspaceId:string,now=Date.now()):Promise<DeliveryRecord>{
    return this.exclusive(workspaceId,()=>this.markCleanupOwned(workspaceId,now));
  }
  private async markCleanupOwned(workspaceId:string,now:number):Promise<DeliveryRecord>{
    this.require(workspaceId);const record=await this.workspaces.reconcile(workspaceId),delivery=record.payload.delivery;
    if(!delivery?.manifest||!['frozen','verified','pending','approved','cleanup_pending'].includes(delivery.phase))throw new Error('DELIVERY_NOT_FROZEN');
    if(!Number.isFinite(now)||now-delivery.manifest.createdAt<7*86400000||delivery.phase==='cleanup_pending')return delivery;
    const next:DeliveryRecord={...delivery,priorPhase:delivery.phase,phase:'cleanup_pending'};
    await this.save(record,next,'cleanup_pending');return next;
  }
  async recycle(request:{workspaceId:string;identity:FreezeRequest['identity'];manifestSha256:string;authorization:'recycle_verified_workspace'}):Promise<DeliveryRecord>{
    return this.exclusive(request.workspaceId,()=>this.recycleOwned(request));
  }
  private async assertRecycleCandidate(record:WorkspaceRecord,delivery:DeliveryRecord):Promise<void>{
    const candidate=delivery.candidate;if(!candidate)return;
    if(candidate.cwd!==join(delivery.directory,'candidate')||candidate.evidence.writerStopped!==true)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    await noLinks(candidate.cwd);const physical=await lstat(candidate.cwd,{bigint:true});
    if(!physical.isDirectory()||candidate.directoryIdentity!==`${physical.dev}:${physical.ino}:${physical.birthtimeNs}`)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    const identity={...delivery.identity,runId:`verify-${delivery.operationId}`,expectedTurnId:`verify-${delivery.artifactId}`};
    await stoppedProof(this.options.runtime,join(record.controlRoot,'.meta','runtime',`${identity.runId}.json`),identity);
    await this.candidateEntity(record,candidate);
    if(candidate.diskDigest!==await diskDigest(candidate.cwd))throw new Error('DELIVERY_CANDIDATE_PRESERVED');
    // The digest omits the root and its .git marker, so also bind the entity after the asynchronous proof.
    const current=await lstat(candidate.cwd,{bigint:true});
    if(!current.isDirectory()||candidate.directoryIdentity!==`${current.dev}:${current.ino}:${current.birthtimeNs}`)throw new Error('DELIVERY_CANDIDATE_PRESERVED');
  }
  private async recycleOwned(request:{workspaceId:string;identity:FreezeRequest['identity'];manifestSha256:string;authorization:'recycle_verified_workspace'}):Promise<DeliveryRecord>{
    let record=this.require(request.workspaceId);if(request.authorization!=='recycle_verified_workspace')throw new Error('DELIVERY_RECYCLE_AUTHORIZATION_REQUIRED');
    await this.workspaces.refreshStopped(record,request.identity);let delivery=await this.verifyArtifact(record,request.manifestSha256);
    if(!sameExecutionIdentity(delivery.identity,request.identity)||delivery.phase!=='cleanup_pending'||this.runtimes.has(record.id))throw new Error('DELIVERY_RECYCLE_BLOCKED');
    if(this.workspaces.list().some(other=>other.id!==record.id&&other.commonDir===record.commonDir&&other.baselineSha===record.baselineSha&&other.phase!=='removed'))throw new Error('DELIVERY_SHARED_BASELINE_PRESERVED');
    if(delivery.manifest!.diskDigest!==await diskDigest(record.cwd))throw new Error('DELIVERY_NEW_CHANGES_PRESERVED');
    {
      await this.assertRecycleCandidate(record,delivery);
      await this.options.checkpoint?.('before_recycle',delivery);
      await this.workspaces.withGitLock(record,async()=>{
        await this.workspaces.assertStopped(record,request.identity);await this.verifyArtifact(record,request.manifestSha256,true);
        if(delivery.manifest!.diskDigest!==await diskDigest(record.cwd))throw new Error('DELIVERY_NEW_CHANGES_PRESERVED');
        if(delivery.candidate){
          await this.assertRecycleCandidate(record,delivery);
          await git(record.sourceCwd,['worktree','remove','--force',delivery.candidate.cwd]);
        }
        await git(record.sourceCwd,['worktree','remove','--force',record.cwd]);
        const inventory=await text(record.sourceCwd,['worktree','list','--porcelain']);
        if(inventory.includes(`worktree ${record.cwd.replaceAll('\\','/')}`))throw new Error('DELIVERY_UNREGISTER_FAILED');
      });
      delivery={...delivery,phase:'removed'};record=await this.save(record,delivery,'removed');await this.workspaces.releaseRemoved(record);return delivery;
    }
  }
  async close():Promise<void>{
    await Promise.allSettled(this.operations);
    for(const [id,runtime] of this.runtimes){runtime.fence();const evidence=await runtime.stop({graceMs:200,deadlineMs:5000});if(evidence.writerStopped!==true)throw new Error('DELIVERY_VERIFICATION_STOP_UNKNOWN');await runtime.close();this.runtimes.delete(id);this.starts.delete(id);this.releaseVerify(id);}
    for(const [id,starting] of this.starts){await stoppedProof(this.options.runtime,starting.recordPath,starting.identity);this.starts.delete(id);this.releaseVerify(id);}
  }
  private releaseVerify(id:string){const held=this.verifyPermits.get(id);if(held){held.permit.release(held.ownerToken);this.verifyPermits.delete(id);}}
}
