import { z } from 'zod';
import { hashAnchorLines,knowledgeFileSnapshot } from '@vane/knowledge-factory';
import {synchronizeManagedInstructions as managedInstructions,type ProposalService,type RuntimeStore} from '@vane/orchestrator';
import {createHash} from 'node:crypto';
import type { Projects } from './projects.js';
import { identitySchema } from './request-schemas.js';

export const initializationSchema=z.object({action:z.enum(['pack_inside','pack_outside','fast_card','instructions']),taskId:z.string(),identity:identitySchema,
  packId:z.string().min(1).default('project'),path:z.string().min(1).default('starter.md'),instructions:z.string().min(1).max(8000).optional()}).strict();
export function initializationProposal(projectId:string,input:z.infer<typeof initializationSchema>,projects:Projects,store:RuntimeStore,proposals:ProposalService) {
  const project=projects.require(projectId);
  if(input.action==='instructions'){
    if(!input.instructions)throw new Error('INSTRUCTIONS_REQUIRED');
    const target=knowledgeFileSnapshot(project.cwd,'AGENTS.md'),before=target.bytes?new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(target.bytes):'';
    return proposals.propose({projectId,taskId:input.taskId,identity:input.identity,packId:'@instructions',path:'AGENTS.md',targetKind:'agent_instructions',
      content:managedInstructions(before,input.instructions),expectedTargetDigest:target.digest,appliesTo:[],evidence:['Manual non-destructive managed block synchronization']});
  }
  if(input.action==='pack_inside'||input.action==='pack_outside'){
    const packId=input.action==='pack_inside'?'@pack-inside':'@pack-outside';
    const target=knowledgeFileSnapshot(projects.writablePack(projectId,packId).directory,'okf-pack.yaml');if(target.bytes!==null)throw new Error('PACK_ALREADY_INITIALIZED');
    return proposals.propose({projectId,taskId:input.taskId,identity:input.identity,
    packId:input.action==='pack_inside'?'@pack-inside':'@pack-outside',path:'okf-pack.yaml',targetKind:'pack_manifest',
    content:`name: ${JSON.stringify(project.name)}\nokf_version: "0.3"\n`,expectedTargetDigest:target.digest,appliesTo:[],evidence:['Manual knowledge pack initialization; no execution verification']});}
  const task=store.getTask(input.taskId);
  if(task?.kind!=='kb_maintenance')throw new Error('LIBRARIAN_TASK_REQUIRED');
  const facts=projects.index(projectId).lookup_facts('',{mode:'inspect',limit:100}).facts.filter(fact=>fact.state==='fresh');
  const body=facts.map(fact=>`- Declared ${fact.kind}: ${JSON.stringify(fact.value)}`).join('\n')||'No engineering facts are declared yet.';
  const dependencies=new Map(facts.flatMap(fact=>fact.dependencies).map(source=>[source.path,source.sha256]));
  const anchors=[...dependencies].map(([path,sha256])=>{
    const snapshot=knowledgeFileSnapshot(project.cwd,path);if(!snapshot.bytes||createHash('sha256').update(snapshot.bytes).digest('hex')!==sha256)throw new Error('FACTS_CHANGED_RETRY');
    const source=new TextDecoder('utf8',{fatal:true}).decode(snapshot.bytes),lines=[1,source.replaceAll('\r\n','\n').split('\n').length] as const;
    return {path,lines,exactLfSha256:hashAnchorLines(source,lines)};
  });
  return proposals.propose({projectId,taskId:input.taskId,identity:input.identity,packId:input.packId,path:input.path,
    content:`---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n  entry_node: true\n  anchors: ${JSON.stringify(anchors)}\n---\n# Project starter card\n\n${body}\n\nDeclarations are not execution verification.\n`,
    appliesTo:[],evidence:['Manual starter-card generation from current declarations',`Librarian Run ${input.identity.runId}`]});
}
