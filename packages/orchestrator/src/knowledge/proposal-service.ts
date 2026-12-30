import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameExecutionIdentity, type ExecutionIdentity } from '@vane/agent-gateway';
import { atomicKnowledgeReplace, knowledgeDirectoryIdentity, knowledgeFileDigest, knowledgeFileSnapshot, parseOkfDocument } from '@vane/knowledge-factory';
import type { RuntimeStore,SupportingRecord } from '../store/runtime-store.js';
import {managedInstructionsPayload,synchronizeManagedInstructions} from './managed-instructions.js';

export interface KnowledgeProposal {
  readonly targetKind?:'knowledge'|'pack_manifest'|'agent_instructions';
  readonly id:string;readonly projectId:string;readonly taskId:string;readonly identity:ExecutionIdentity;
  readonly packId:string;readonly path:string;readonly root:string;
  readonly rootIdentity:string;
  readonly artifactPath:string;readonly artifactDigest:string;readonly targetDigest:string;
  readonly content:string;readonly appliesTo:readonly string[];readonly evidence:readonly string[];
  readonly diff:{readonly before:string|null;readonly after:string};
  readonly status:'proposed'|'rejected'|'writing'|'not_effective'|'effective'|'conflict';
  readonly approvalRequestId?:string;
}
export interface KnowledgeApproval {
  readonly identity:ExecutionIdentity;readonly artifactDigest:string;readonly targetDigest:string;readonly approvalRequestId:string;
}
function sameKnowledgeApproval(left:KnowledgeApproval,right:KnowledgeApproval):boolean {
  return sameExecutionIdentity(left.identity,right.identity)&&left.artifactDigest===right.artifactDigest
    &&left.targetDigest===right.targetDigest&&left.approvalRequestId===right.approvalRequestId;
}
function proposedDocument(input:Pick<KnowledgeProposal,'packId'|'path'|'content'|'targetKind'>) {
  const document=parseOkfDocument({packId:input.packId,relPath:input.path,source:input.content});
  if((input.targetKind??'knowledge')==='knowledge'){
    if(document.key===null)throw new Error('INVALID_KNOWLEDGE_DOCUMENT');
    if(!document.frontmatter.x_vane||document.console.layer!=='L2'||document.console.conflicted)throw new Error('NEW_KNOWLEDGE_REQUIRES_X_VANE_L2');
  }
  return document;
}
type KnowledgeWritePhase='prepared'|'written'|'not_effective'|'effective'|'conflict';
interface KnowledgeWriteIntent extends Readonly<Record<string,unknown>> {
  readonly kind:'knowledge_write';readonly proposalId:string;readonly approval:KnowledgeApproval;readonly root:string;readonly path:string;
  readonly phase:KnowledgeWritePhase;readonly unresolved:boolean;
  readonly old:{readonly digest:string;readonly type:'regular'|'absent';readonly mode:number;readonly bytes:string|null};
  readonly new:{readonly sha256:string;readonly digest?:string;readonly mode:number;readonly type:'regular'};
}
type KnowledgeWriteRecord=Omit<SupportingRecord,'data'>&{readonly data:KnowledgeWriteIntent};
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const artifactDigest=(proposal:Pick<KnowledgeProposal,'identity'|'rootIdentity'|'packId'|'path'|'content'|'appliesTo'|'evidence'|'targetDigest'|'targetKind'>)=>sha(JSON.stringify([
  proposal.identity,proposal.rootIdentity,proposal.packId,proposal.path,proposal.content,proposal.appliesTo,proposal.evidence,proposal.targetDigest,
  ...(proposal.targetKind?[proposal.targetKind]:[])]));

/** Human approval authority; the factory receives only a checked single-file IO request. */
export class ProposalService {
  constructor(private readonly store:RuntimeStore,private readonly artifactsDirectory:string,
    private readonly pack:(projectId:string,packId:string)=>{readonly directory:string},
    private readonly lock:(root:string)=>Promise<{release():Promise<void>;onLost(listener:()=>void):void}>,
    private readonly indexApproved:(proposal:KnowledgeProposal,approval:KnowledgeApproval)=>Promise<void>,
    private readonly changed:()=>void,
    private readonly pendingLegacyWrite:(proposal:KnowledgeProposal)=>boolean=()=>false) {
    mkdirSync(artifactsDirectory,{recursive:true,mode:0o700});
    // Repair the older intent-first crash window without inventing an approval.
    for(const record of store.listAttentionItems().filter(item=>item.data.kind==='knowledge_write')){
      const intent=this.writeIntent(record.id)!,saved=store.getAttentionItem(`proposal:${intent.data.proposalId}`);
      if(!saved)continue;
      const proposal=this.require(intent.data.proposalId),approval=intent.data.approval;
      if(proposal.approvalRequestId||!sameExecutionIdentity(proposal.identity,approval.identity)||proposal.artifactDigest!==approval.artifactDigest||proposal.targetDigest!==approval.targetDigest)continue;
      const status=intent.data.phase==='effective'?'effective':intent.data.phase==='conflict'?intent.data.unresolved?'conflict':'rejected':intent.data.phase==='not_effective'?'not_effective':'writing';
      this.save({...proposal,status,approvalRequestId:approval.approvalRequestId});
    }
  }
  list(projectId:string):readonly KnowledgeProposal[] {
    return this.store.listAttentionItems().filter(item=>item.data.kind==='knowledge_proposal')
      .map(item=>item.data.proposal as unknown as KnowledgeProposal).filter(proposal=>proposal.projectId===projectId);
  }
  require(id:string):KnowledgeProposal {
    const record=this.store.getAttentionItem(`proposal:${id}`);
    if(!record||record.data.kind!=='knowledge_proposal')throw new Error('PROPOSAL_NOT_FOUND');
    return record.data.proposal as unknown as KnowledgeProposal;
  }
  private save(proposal:KnowledgeProposal):void {
    this.store.putAttentionItem({id:`proposal:${proposal.id}`,taskId:proposal.taskId,data:{kind:'knowledge_proposal',proposal}});this.changed();
  }
  private effective(proposal:KnowledgeProposal):KnowledgeProposal {
    if(proposal.status==='effective')return proposal;
    const repaired={...proposal,status:'effective' as const};this.save(repaired);return repaired;
  }
  private writeIntent(id:string):KnowledgeWriteRecord|undefined {
    const record=this.store.getAttentionItem(id);if(!record)return undefined;
    const value=record.data,old=value.old as Record<string,unknown>|undefined,next=value.new as Record<string,unknown>|undefined;
    if(value.kind!=='knowledge_write'||typeof value.proposalId!=='string'||typeof value.root!=='string'||typeof value.path!=='string'
      ||!['prepared','written','not_effective','effective','conflict'].includes(String(value.phase))||typeof value.unresolved!=='boolean'
      ||!value.approval||typeof value.approval!=='object'||!old||!next||typeof old.digest!=='string'||!/^[a-f0-9]{64}$/.test(old.digest)
      ||(old.type!=='regular'&&old.type!=='absent')||!Number.isSafeInteger(old.mode)||Number(old.mode)<0||Number(old.mode)>0o777
      ||!(old.bytes===null||typeof old.bytes==='string')||typeof next.sha256!=='string'||!/^[a-f0-9]{64}$/.test(next.sha256)
      ||next.type!=='regular'||!Number.isSafeInteger(next.mode)||Number(next.mode)<0||Number(next.mode)>0o777)throw new Error('INVALID_KNOWLEDGE_INTENT');
    return record as KnowledgeWriteRecord;
  }
  private identity(taskId:string,projectId:string,identity:ExecutionIdentity):void {
    const task=this.store.getTask(taskId),run=this.store.getRun(identity.runId);
    if(!task||task.projectId!==projectId||!run||run.taskId!==taskId||!sameExecutionIdentity(identity,run.identity))throw new Error('STALE_IDENTITY');
    if(task.requirementRevision!==undefined&&(task.requirementRevision!==identity.requirementRevision
      ||!task.dispatch||!sameExecutionIdentity(identity,task.dispatch.identity)))throw new Error('STALE_IDENTITY');
  }
  observe(projectId:string,taskId:string,identity:ExecutionIdentity,note:string,details?:{readonly kind:'note'|'pitfall';readonly appliesTo:readonly string[];
    readonly trap?:string|undefined;readonly fix?:string|undefined;readonly evidence:readonly string[];readonly invalidatedBy?:string|undefined}):{id:string;layer:'L1'} {
    this.identity(taskId,projectId,identity);const id=randomUUID();
    if(details?.kind==='pitfall'&&(!details.appliesTo.length||!details.trap||!details.fix))throw new Error('PITFALL_OBSERVATION_SCOPE_REQUIRED');
    const text=note.trim()||[details?.trap,details?.fix].filter(Boolean).join('\n');if(!text)throw new Error('OBSERVATION_REQUIRED');
    this.store.putAttentionItem({id:`observation:${id}`,taskId,data:{kind:'observation',projectId,identity,note:text,layer:'L1',
      ...(details?{observationKind:details.kind,appliesTo:details.appliesTo,trap:details.trap??null,fix:details.fix??null,evidence:details.evidence,invalidatedBy:details.invalidatedBy??null}:{}),verification:'unverified'}});
    this.changed();return {id,layer:'L1'};
  }
  observations(projectId:string) {
    return this.store.listAttentionItems().filter(item=>item.data.kind==='observation'&&item.data.projectId===projectId).map(item=>item.data);
  }
  propose(input:{projectId:string;taskId:string;identity:ExecutionIdentity;packId:string;path:string;content:string;appliesTo:readonly string[];evidence:readonly string[];targetKind?:NonNullable<KnowledgeProposal['targetKind']>;expectedTargetDigest?:string}):KnowledgeProposal {
    this.identity(input.taskId,input.projectId,input.identity);
    if(input.packId.startsWith('@')&&!(input.packId==='@instructions'&&input.targetKind==='agent_instructions'&&input.path==='AGENTS.md')
      &&!(['@pack-inside','@pack-outside'].includes(input.packId)&&input.targetKind==='pack_manifest'&&input.path==='okf-pack.yaml'))throw new Error('RESERVED_INITIALIZATION_TARGET');
    if(!input.path.endsWith('.md')&&input.targetKind!=='pack_manifest')throw new Error('KNOWLEDGE_PATH_REQUIRED');
    const document=proposedDocument(input);
    input={...input,appliesTo:[...new Set([...input.appliesTo,...document.console.appliesTo])]};
    const root=this.pack(input.projectId,input.packId).directory,rootIdentity=knowledgeDirectoryIdentity(root),target=knowledgeFileSnapshot(root,input.path);
    if(input.expectedTargetDigest&&input.expectedTargetDigest!==target.digest)throw new Error('TARGET_CHANGED');
    const before=target.bytes===null?null:new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(target.bytes);
    if(input.targetKind==='agent_instructions'&&input.content!==synchronizeManagedInstructions(before??'',managedInstructionsPayload(input.content)))throw new Error('UNMANAGED_INSTRUCTIONS_CHANGED');
    if(target.bytes!==null){const current=parseOkfDocument({packId:input.packId,relPath:input.path,source:target.bytes});
      if(current.console.layer==='L3'||current.console.conflicted)throw new Error('SHARED_KNOWLEDGE_READ_ONLY');}
    if(knowledgeDirectoryIdentity(root)!==rootIdentity)throw new Error('TARGET_DIRECTORY_CHANGED');
    const duplicate=this.list(input.projectId).find(proposal=>proposal.packId===input.packId&&proposal.path===input.path
      &&proposal.rootIdentity===rootIdentity&&proposal.targetDigest===target.digest&&proposal.content===input.content&&proposal.status==='proposed'
      &&sameExecutionIdentity(proposal.identity,input.identity));
    if(duplicate)return duplicate;
    this.observe(input.projectId,input.taskId,input.identity,`Knowledge proposal for ${input.packId}:${input.path}`);
    const id=randomUUID(),artifactPath=join(this.artifactsDirectory,`${id}.md`),descriptor=openSync(artifactPath,'wx',0o600);
    try{writeFileSync(descriptor,input.content,'utf8');fsyncSync(descriptor);}finally{closeSync(descriptor);}
    const proposal:KnowledgeProposal={...input,id,root,rootIdentity,artifactPath,targetDigest:target.digest,
      artifactDigest:artifactDigest({...input,rootIdentity,targetDigest:target.digest}),status:'proposed',
      diff:{before,after:input.content}};
    this.save(proposal);return proposal;
  }
  reject(id:string,identity:ExecutionIdentity,note:string):KnowledgeProposal {
    const proposal=this.require(id);this.identity(proposal.taskId,proposal.projectId,identity);
    if(!sameExecutionIdentity(identity,proposal.identity)||proposal.status!=='proposed')throw new Error('PROPOSAL_BLOCKED');
    this.observe(proposal.projectId,proposal.taskId,identity,note);
    const rejected={...proposal,status:'rejected' as const};this.save(rejected);return rejected;
  }
  conflict(id:string) {
    const proposal=this.require(id);
    if(proposal.status!=='conflict')throw new Error('PROPOSAL_NOT_CONFLICTED');
    const current=knowledgeFileSnapshot(proposal.root,proposal.path);
    return {targetDigest:current.digest,content:current.bytes===null?null:new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(current.bytes)};
  }
  async preserveExternal(id:string,identity:ExecutionIdentity,targetDigest:string):Promise<KnowledgeProposal> {
    let proposal=this.require(id);this.identity(proposal.taskId,proposal.projectId,identity);
    if(!sameExecutionIdentity(identity,proposal.identity)||proposal.status!=='conflict'||!proposal.approvalRequestId)throw new Error('PROPOSAL_BLOCKED');
    const held=await this.lock(proposal.root);let lost=false;held.onLost(()=>{lost=true;});
    try{
      proposal=this.require(id);this.identity(proposal.taskId,proposal.projectId,identity);
      if(proposal.status!=='conflict'||this.pack(proposal.projectId,proposal.packId).directory!==proposal.root
        ||knowledgeDirectoryIdentity(proposal.root)!==proposal.rootIdentity||knowledgeFileSnapshot(proposal.root,proposal.path).digest!==targetDigest||lost)throw new Error('TARGET_CHANGED');
      const intent=this.writeIntent(`knowledge-write:${proposal.approvalRequestId}`);
      if(!intent||intent.data.proposalId!==id||!intent.data.unresolved)throw new Error('RECOVERY_INTENT_REQUIRED');
      const rejected={...proposal,status:'rejected' as const};
      this.store.putAttentionItems([{...intent,data:{...intent.data,phase:'conflict',unresolved:false}},
        {id:`proposal:${id}`,taskId:proposal.taskId,data:{kind:'knowledge_proposal',proposal:rejected}}]);
      this.observe(proposal.projectId,proposal.taskId,identity,`External edit preserved for ${proposal.packId}:${proposal.path}; original backup retained.`);
      this.changed();return rejected;
    }finally{await held.release();}
  }
  rebase(id:string,identity:ExecutionIdentity):KnowledgeProposal {
    const proposal=this.require(id),intent=proposal.approvalRequestId?this.writeIntent(`knowledge-write:${proposal.approvalRequestId}`):undefined;
    if(proposal.status!=='rejected'||intent?.data.phase!=='conflict'||intent.data.unresolved)throw new Error('PRESERVE_EXTERNAL_FIRST');
    const target=knowledgeFileSnapshot(proposal.root,proposal.path),before=target.bytes===null?'':new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(target.bytes);
    const content=proposal.targetKind==='agent_instructions'?synchronizeManagedInstructions(before,managedInstructionsPayload(proposal.content)):proposal.content;
    return this.propose({projectId:proposal.projectId,taskId:proposal.taskId,identity,packId:proposal.packId,path:proposal.path,
      content,expectedTargetDigest:target.digest,appliesTo:proposal.appliesTo,evidence:proposal.evidence,...(proposal.targetKind?{targetKind:proposal.targetKind}:{})});
  }
  async approve(id:string,approval:KnowledgeApproval):Promise<KnowledgeProposal> {
    let proposal=this.require(id);this.identity(proposal.taskId,proposal.projectId,approval.identity);
    proposedDocument(proposal);
    if(!sameExecutionIdentity(proposal.identity,approval.identity)||proposal.artifactDigest!==approval.artifactDigest
      ||proposal.targetDigest!==approval.targetDigest)throw new Error('APPROVAL_MISMATCH');
    const intentId=`knowledge-write:${approval.approvalRequestId}`;let existing=this.writeIntent(intentId);
    if(existing&&(existing.data.proposalId!==id||!sameKnowledgeApproval(existing.data.approval,approval)))throw new Error('APPROVAL_ID_REUSED');
    if(existing?.data.phase==='conflict'&&!existing.data.unresolved)throw new Error('RECOVERY_ABANDONED');
    if(existing?.data.phase==='effective')return this.effective(proposal);
    if(!existing&&proposal.status!=='proposed')throw new Error('PROPOSAL_BLOCKED');
    const root=this.pack(proposal.projectId,proposal.packId).directory;
    if(root!==proposal.root||knowledgeDirectoryIdentity(root)!==proposal.rootIdentity)throw new Error('TARGET_REMOUNTED');
    const held=await this.lock(root);let lost=false;held.onLost(()=>{lost=true;});
    try {
      existing=this.writeIntent(intentId);proposal=this.require(id);
      this.identity(proposal.taskId,proposal.projectId,approval.identity);
      proposedDocument(proposal);
      if(this.pack(proposal.projectId,proposal.packId).directory!==root)throw new Error('TARGET_REMOUNTED');
      if(existing&&(existing.data.proposalId!==id||!sameKnowledgeApproval(existing.data.approval,approval)))throw new Error('APPROVAL_ID_REUSED');
      if(existing?.data.phase==='conflict'&&!existing.data.unresolved)throw new Error('RECOVERY_ABANDONED');
      if(existing?.data.phase==='effective')return this.effective(proposal);
      if(!existing&&proposal.status!=='proposed')throw new Error('PROPOSAL_BLOCKED');
      if(knowledgeDirectoryIdentity(root)!==proposal.rootIdentity)throw new Error('TARGET_REMOUNTED');
      if(this.pendingLegacyWrite(proposal))throw new Error('TARGET_RECOVERY_REQUIRED');
      const artifact=knowledgeFileSnapshot(this.artifactsDirectory,`${id}.md`);
      if(artifact.bytes===null||sha(artifact.bytes)!==sha(proposal.content)||artifactDigest(proposal)!==approval.artifactDigest||lost)throw new Error('ARTIFACT_CHANGED');
      const target=knowledgeFileSnapshot(root,proposal.path);
      const nextContent=sha(proposal.content),mode=existing?existing.data.new.mode:target.mode,
        nextDigest=knowledgeFileDigest(Buffer.from(proposal.content),mode,'regular');
      if(existing){
        const old=existing.data.old;
        if(target.digest!==old.digest&&target.digest!==nextDigest){
          proposal={...proposal,status:'conflict'};this.save(proposal);throw new Error('RECOVERY_CONFLICT');
        }
      }else{
        if(target.digest!==approval.targetDigest)throw new Error('TARGET_CHANGED');
        if(this.store.listAttentionItems().some(item=>item.data.kind==='knowledge_write'&&item.data.unresolved===true
          &&item.data.root===root&&item.data.path===proposal.path))throw new Error('TARGET_RECOVERY_REQUIRED');
        proposal={...proposal,status:'writing',approvalRequestId:approval.approvalRequestId};
        this.store.putAttentionItems([{id:intentId,taskId:proposal.taskId,data:{kind:'knowledge_write',proposalId:id,approval,root,path:proposal.path,
          old:{digest:target.digest,type:target.type,mode:target.mode,bytes:target.bytes===null?null:Buffer.from(target.bytes).toString('base64')},
          new:{sha256:nextContent,digest:nextDigest,mode:target.mode,type:'regular'},phase:'prepared',unresolved:true}},
          {id:`proposal:${id}`,taskId:proposal.taskId,data:{kind:'knowledge_proposal',proposal}}]);this.changed();
      }
      const update=(phase:KnowledgeWritePhase,unresolved:boolean)=>{
        const intent=this.writeIntent(intentId)!;this.store.putAttentionItem({...intent,data:{...intent.data,phase,unresolved}});this.changed();
      };
      proposal={...proposal,status:'writing',approvalRequestId:approval.approvalRequestId};this.save(proposal);
      if(target.digest!==nextDigest){if(lost)throw new Error('TARGET_LOCK_LOST');atomicKnowledgeReplace(root,proposal.path,Buffer.from(proposal.content),approval.targetDigest,proposal.rootIdentity);}
      update('written',true);
      try {
        if(lost)throw new Error('TARGET_LOCK_LOST');
        await this.indexApproved(proposal,approval);if(lost)throw new Error('TARGET_LOCK_LOST');
        proposal={...proposal,status:'effective'};
        const intent=this.writeIntent(intentId)!;
        this.store.putAttentionItems([{...intent,data:{...intent.data,phase:'effective',unresolved:false}},
          {id:`proposal:${proposal.id}`,taskId:proposal.taskId,data:{kind:'knowledge_proposal',proposal}}]);
        this.changed();return proposal;
      }catch{update('not_effective',true);proposal={...proposal,status:'not_effective'};this.save(proposal);return proposal;}
    }finally{await held.release();}
  }
}
